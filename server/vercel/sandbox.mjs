import { Sandbox } from "@vercel/sandbox";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { dockerStageArgs, WorkerFailure } from "../worker-contract.mjs";

// The Sandbox guest starts with its services in the root cgroup. Move them into
// a leaf before enabling domain controllers for Docker's sibling cgroups.
const prepareCgroups = `
  cd /sys/fs/cgroup
  [ -f cgroup.controllers ] || exit 0
  mkdir -p fileclinic-services
  while IFS= read -r pid; do
    if ! { printf '%s\\n' "$pid" > fileclinic-services/cgroup.procs; } 2>/dev/null; then
      [ ! -d "/proc/$pid" ] || exit 1
    fi
  done < cgroup.procs
  printf '%s\\n' '+cpu +memory +pids' > cgroup.subtree_control
`;

async function startDocker(sandbox, signal) {
  const setup = await sandbox.runCommand({ cmd: "sh", args: ["-ec", prepareCgroups], sudo: true, signal });
  if (setup.exitCode !== 0) throw new WorkerFailure("FileClinic could not configure the worker’s resource limits.", setup.exitCode);
  await sandbox.runCommand({ cmd: "dockerd", args: ["--iptables=false", "--bridge=none"], sudo: true, detached: true, signal });
  for (let attempt = 0; attempt < 20; attempt++) {
    if ((await sandbox.runCommand({ cmd: "docker", args: ["info"], sudo: true, signal })).exitCode === 0) return;
    await delay(750, undefined, { signal });
  }
  throw new WorkerFailure("The isolated worker could not start Docker.");
}

export async function sandboxRunner(workSignal, snapshotId = process.env.CLINIC_SANDBOX_SNAPSHOT_ID) {
  const sandbox = await Sandbox.create({
    source: { type: "snapshot", snapshotId },
    networkPolicy: "deny-all",
    persistent: false,
    resources: { vcpus: 2 },
    timeout: 280_000,
    signal: workSignal,
  });

  async function run(cmd, args, signal, sudo = false) {
    const result = await sandbox.runCommand({ cmd, args, sudo, signal });
    if (result.exitCode !== 0) throw new WorkerFailure("The isolated worker workspace could not be prepared.", result.exitCode);
  }
  try { await startDocker(sandbox, workSignal); }
  catch (error) { await sandbox.stop().catch(() => {}); throw error; }

  return {
    stop: () => sandbox.stop(),
    runStage: async ({ recordDir, verb, kind, files, formats, settings, outputFormat, plan, signal, accept }) => {
      const id = randomUUID();
      const remote = "/tmp/fileclinic-" + id;
      const output = join(recordDir, "download-" + id);
      const stageSignal = AbortSignal.any([signal, AbortSignal.timeout(150_000)]);
      const entries = files.map((_, index) => "input-" + index + "." + formats[index]);
      await mkdir(output);
      try {
        await run("mkdir", ["-p", remote + "/input", remote + "/output"], stageSignal);
        await run("chmod", ["0777", remote + "/output"], stageSignal);
        for (const [index, file] of files.entries()) {
          await sandbox.writeFiles([{ path: remote + "/input/" + entries[index], content: await readFile(file), mode: 0o644 }], { signal: stageSignal });
        }
        await sandbox.writeFiles([{
          path: remote + "/input/manifest.json", mode: 0o644,
          content: Buffer.from(JSON.stringify({ files: entries, formats, settings, outputFormat, plan })),
        }], { signal: stageSignal });

        const result = await sandbox.runCommand({
          cmd: "docker", args: dockerStageArgs("run", "fileclinic-" + id, remote, kind, verb),
          sudo: true, signal: stageSignal,
        });
        // Reject symlinks, hard links and oversized outputs before reading through the SDK.
        async function safeOutput(leaf, max) {
          const path = remote + "/output/" + leaf;
          const stat = await sandbox.runCommand({ cmd: "stat", args: ["--format=%F|%s|%h", path], signal: stageSignal });
          if (stat.exitCode) return null;
          const [type, length, links] = (await stat.stdout()).trim().split("|");
          if (type !== "regular file" || Number(length) < 1 || Number(length) > max || links !== "1") {
            throw new WorkerFailure("The isolated worker returned an invalid file.");
          }
          return path;
        }
        async function readJson(leaf, max) {
          const path = await safeOutput(leaf, max);
          if (!path) return null;
          const data = await sandbox.readFileToBuffer({ path }, { signal: stageSignal });
          return data && JSON.parse(data.toString("utf8"));
        }
        if (result.exitCode !== 0) {
          const error = await readJson("error.json", 4096).catch(() => null);
          if (!error && result.exitCode === 125) {
            console.warn("FileClinic Sandbox could not launch Docker worker", { kind, verb, exitCode: result.exitCode });
            throw new WorkerFailure("The isolated worker could not start. Try again or contact the site owner.", result.exitCode);
          }
          throw new WorkerFailure(typeof error?.error === "string" ? error.error.slice(0, 260) : "The isolated worker could not process this file.", result.exitCode);
        }
        const data = await readJson("result.json", 2_000_000);
        if (!data) throw new WorkerFailure("The isolated worker returned no results.");
        const count = data.analysis?.pageCount ?? data.pageCount;
        if (verb !== "operate" && (!Number.isInteger(count) || count < 1 || count > 40)) {
          throw new WorkerFailure("The isolated worker returned an invalid page count.");
        }
        const artifacts = verb === "operate" ? [["result." + outputFormat, 90_000_000]]
          : Array.from({ length: count }, (_, i) => ["page-" + i + ".jpg", 5_000_000]);
        for (const [leaf, limit] of artifacts) {
          const path = await safeOutput(leaf, limit);
          if (!path || !await sandbox.downloadFile({ path }, { path: join(output, leaf) }, { signal: stageSignal })) {
            throw new WorkerFailure("The isolated worker did not return a required file.");
          }
        }
        return await accept(data, output);
      } catch (error) {
        if (stageSignal.aborted && !signal.aborted) throw new WorkerFailure("This worker reached its time limit and was stopped.");
        throw error;
      } finally {
        const args = ["rm", "--force", "fileclinic-" + id];
        await sandbox.runCommand({ cmd: "docker", args, sudo: true, signal: AbortSignal.timeout(4000) }).catch(() => {});
        await sandbox.runCommand({ cmd: "rm", args: ["-rf", remote], sudo: true, signal: AbortSignal.timeout(4000) }).catch(() => {});
        await rm(output, { recursive: true, force: true });
      }
    },
  };
}
