import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sandboxRunner } from "../server/vercel/sandbox.mjs";

export async function checkWorkerSnapshot(snapshotId) {
  if (!snapshotId) throw new Error("Set CLINIC_SANDBOX_SNAPSHOT_ID to the worker snapshot ID.");
  const directory = await mkdtemp(join(tmpdir(), "fileclinic-worker-check-"));
  const signal = AbortSignal.timeout(230_000);
  let worker;
  try {
    worker = await sandboxRunner(signal, snapshotId);
    for (const [name, format, kind] of [
      ["river-notes-01.jpg", "jpeg", "image"],
      ["harbor-application-scan.pdf", "pdf", "pdf"],
    ]) {
      const file = fileURLToPath(new URL("../samples/" + name, import.meta.url));
      await worker.runStage({
        recordDir: directory, verb: "inspect", kind, files: [file], formats: [format], signal,
        accept: async (data, output) => {
          assert.equal(data.format, format);
          assert.equal(data.bytes, (await stat(file)).size);
          assert.ok(data.pageCount > 0);
          assert.ok((await stat(join(output, "page-0.jpg"))).size > 0);
        },
      });
      console.log("Verified Vercel " + kind + " worker with " + name);
    }
  } finally {
    try { if (worker) await worker.stop(); }
    finally { await rm(directory, { force: true, recursive: true }); }
  }
}

if (import.meta.main) await checkWorkerSnapshot(process.env.CLINIC_SANDBOX_SNAPSHOT_ID);
