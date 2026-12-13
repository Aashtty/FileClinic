import { Sandbox } from "@vercel/sandbox";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { checkWorkerSnapshot } from "./check-vercel-worker.mjs";

const directory = "/tmp/fileclinic-build";
const files = ["Dockerfile", "worker.py", "requirements-pdf.txt", "requirements-image.txt"];
const sandbox = await Sandbox.create({ resources: { vcpus: 2 }, timeout: 600_000 });

async function run(cmd, args, options = {}) {
  const result = await sandbox.runCommand({ cmd, args, ...options });
  if (result.exitCode !== 0) throw new Error(cmd + " exited with " + result.exitCode);
}

try {
  const log = { stdout: process.stdout, stderr: process.stderr };
  const sudo = { sudo: true, ...log };
  console.log("Installing Docker in the Vercel Sandbox");
  await run("apt-get", ["update"], sudo);
  await run("apt-get", ["install", "-y", "--no-install-recommends", "docker.io"], sudo);
  await sandbox.runCommand({ cmd: "dockerd", args: [], sudo: true, detached: true });
  let ready = false;
  for (let attempt = 0; attempt < 30 && !ready; attempt++) {
    ready = (await sandbox.runCommand({ cmd: "docker", args: ["info"], sudo: true })).exitCode === 0;
    if (!ready) await delay(750);
  }
  if (!ready) throw new Error("Docker did not start in the Vercel Sandbox.");
  await run("mkdir", ["-p", directory + "/workers"]);
  await sandbox.writeFiles(await Promise.all(files.map(async name => ({
    path: directory + "/workers/" + name,
    content: await readFile(new URL("../workers/" + name, import.meta.url)),
  }))));
  for (const target of ["image", "pdf"]) {
    console.log("Building the FileClinic " + target + " worker");
    await run("docker", ["build", "--target", target, "--tag", "fileclinic-" + target + ":1.0.0", "-f", "workers/Dockerfile", "."], {
      ...sudo, cwd: directory, env: { DOCKER_BUILDKIT: "0" },
    });
  }
  await run("sync", [], sudo);
  const snapshot = await sandbox.snapshot({ expiration: 0 });
  await checkWorkerSnapshot(snapshot.snapshotId);
  console.log("\nCLINIC_SANDBOX_SNAPSHOT_ID=" + snapshot.snapshotId);
} finally {
  if (sandbox.status === "running") {
    await sandbox.update({ persistent: false }).catch(() => {});
    await sandbox.stop().catch(() => {});
  }
}
