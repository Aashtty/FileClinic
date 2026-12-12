import { copyFile, lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { Problem, sniff } from "./validation.mjs";

const WORKERS = Object.freeze({ pdf: "fileclinic-pdf:1.0.0", image: "fileclinic-image:1.0.0" });
const VERBS = new Set(["inspect", "operate", "verify"]);
export const WORKER_LABEL = "dev.fileclinic.worker=1";
const MAX_OUTPUT = 90_000_000;

export class WorkerFailure extends Problem {
  constructor(message, exitCode = null) { super(message, 422); this.exitCode = exitCode; }
}

export const validWorkerStage = (kind, verb) => Object.hasOwn(WORKERS, kind) && VERBS.has(verb);

async function copyArtifact(path, destination, limit) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size < 1 || stat.size > limit) throw new WorkerFailure("The worker returned an invalid file.");
  await copyFile(path, destination);
}

export async function copyPreviews(from, to, count) {
  if (!Number.isInteger(count) || count < 1 || count > 40) throw new WorkerFailure("The worker returned an invalid page count.");
  for (let index = 0; index < count; index++) {
    await copyArtifact(join(from, "page-" + index + ".jpg"), join(to, "page-" + index + ".jpg"), 5_000_000);
  }
}

export function dockerStageArgs(verbCommand, name, hostStage, kind, verb) {
  if (!["run", "create"].includes(verbCommand) || !validWorkerStage(kind, verb)) {
    throw new WorkerFailure("Unsupported worker stage.");
  }
  return [
    verbCommand, "--name", name, "--label", WORKER_LABEL, "--network", "none", "--user", "10001:10001",
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", "--pids-limit", "64",
    "--memory", "1g", "--memory-swap", "1g", "--cpus", "1.25", "--log-driver", "none",
    "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=402653184,mode=1777",
    "--ulimit", "fsize=100000000:100000000",
    "--mount", "type=bind,src=" + join(hostStage, "input") + ",dst=/input,readonly",
    "--mount", "type=bind,src=" + join(hostStage, "output") + ",dst=/output",
    WORKERS[kind], verb, "/input", "/output",
  ];
}

export async function acceptOutput(from, to, format) {
  await copyArtifact(from, to, MAX_OUTPUT);
  const file = await open(to, "r");
  try {
    const header = Buffer.alloc(16);
    await file.read(header, 0, header.length, 0);
    if (sniff(header) !== format) throw new WorkerFailure("The output signature does not match the approved format.");
  } finally { await file.close(); }
}
