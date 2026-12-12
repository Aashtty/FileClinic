import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, copyFile, lstat, mkdir, open, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { dockerStageArgs, validWorkerStage, WorkerFailure, WORKER_LABEL } from "./worker-contract.mjs";
import { constants } from "node:fs";

export const ROOT = resolve(process.env.CLINIC_DATA_DIR ?? ".clinic-data");
const HOST_ROOT = process.env.CLINIC_HOST_DATA_DIR ?? ROOT;
export const localDevelopment = process.env.CLINIC_RUNNER === "local";
const timeBudget = Number(process.env.CLINIC_WORKER_TIMEOUT_MS ?? 150_000);
function command(binary, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      stdio: options.capture ? ["ignore", "pipe", "ignore"] : "ignore",
      env: options.env ?? process.env, signal: options.signal,
      timeout: options.timeout ?? 15_000, killSignal: "SIGKILL",
      detached: options.processGroup ?? false,
    });
    let output = "";
    child.stdout?.on("data", chunk => { if (output.length < 32_768) output += chunk; });
    function killGroup() {
      if (!options.processGroup || !child.pid) return;
      try { process.kill(-child.pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") reject(error); }
    }
    child.once("error", error => { killGroup(); reject(error); });
    child.once("close", code => { if (code === null) killGroup(); resolve({ code, output }); });
  });
}

export async function cleanOrphanWorkers() {
  if (localDevelopment) return;
  const result = await command("docker", ["ps", "-aq", "--filter", "label=" + WORKER_LABEL], { capture: true });
  if (result.code !== 0) throw new WorkerFailure("Docker is unavailable. Resume Docker Desktop and restart the coordinator.");
  for (const id of result.output.trim().split(/\s+/).filter(value => /^[0-9a-f]{12,64}$/.test(value))) {
    await command("docker", ["rm", "--force", id]);
  }
}

async function boundedJson(path, limit = 2_000_000) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > limit) throw new WorkerFailure("The worker returned invalid verification data.");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { return JSON.parse(await handle.readFile("utf8")); }
  finally { await handle.close(); }
}

export async function runStage({ recordDir, verb, kind, files, formats, settings, outputFormat, plan, signal, accept }) {
  if (!validWorkerStage(kind, verb)) throw new WorkerFailure("Unsupported worker stage.");
  signal.throwIfAborted();
  const id = randomUUID();
  const stage = join(recordDir, "stage-" + id);
  const input = join(stage, "input");
  const output = join(stage, "output");
  const tmp = join(stage, "tmp");
  await mkdir(input, { recursive: true, mode: 0o755 });
  let created = false;
  const name = "fileclinic-" + id;
  try {
    await mkdir(output, { mode: 0o755 });
    await chmod(output, 0o777);
    const entries = [];
    for (const [index, file] of files.entries()) {
      const leaf = "input-" + index + "." + formats[index];
      await copyFile(file, join(input, leaf));
      await chmod(join(input, leaf), 0o644);
      entries.push(leaf);
    }
    await writeFile(join(input, "manifest.json"), JSON.stringify({ files: entries, formats, settings, outputFormat, plan }), { mode: 0o644 });
    signal.throwIfAborted();
    let result;
    if (localDevelopment) {
      await mkdir(tmp, { mode: 0o700 });
      result = await command(process.env.CLINIC_PYTHON ?? "python3", [resolve("workers/worker.py"), verb, input, output], {
        signal, timeout: timeBudget, processGroup: process.platform !== "win32", env: { ...process.env, TMPDIR: tmp, OMP_THREAD_LIMIT: "1", OPENBLAS_NUM_THREADS: "1" },
      });
    } else {
      const hostStage = join(HOST_ROOT, relative(ROOT, stage));
      if (hostStage.includes(",")) throw new WorkerFailure("The Docker data path cannot contain a comma.");
      const options = dockerStageArgs("create", name, hostStage, kind, verb);
      created = true;
      const creation = await command("docker", options, { timeout: 20_000 });
      if (creation.code !== 0) throw new WorkerFailure("The predefined " + kind + " worker could not start. Check Docker and build the worker images.", creation.code);
      signal.throwIfAborted();
      result = await command("docker", ["start", "--attach", name], { signal, timeout: timeBudget });
    }
    signal.throwIfAborted();
    if (result.code === null) throw new WorkerFailure("This worker reached its time limit and was stopped.");
    if (result.code !== 0) {
      const detail = await boundedJson(join(output, "error.json"), 4096).catch(() => null);
      const message = typeof detail?.error === "string" ? detail.error.slice(0, 260) : "The isolated worker stopped before producing a result.";
      throw new WorkerFailure(message, result.code);
    }
    const data = await boundedJson(join(output, "result.json"));
    return await accept(data, output);
  } finally {
    if (created) {
      const removal = await command("docker", ["rm", "--force", name], { timeout: 12_000 }).catch(() => null);
      if (!removal || removal.code !== 0) console.warn("Worker cleanup could not be confirmed", id);
    }
    await rm(stage, { recursive: true, force: true });
  }
}
