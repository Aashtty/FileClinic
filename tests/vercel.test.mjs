import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { BlobPreconditionFailedError } from "@vercel/blob";
import { cloudApi } from "../server/vercel/api.mjs";
import { blobPath } from "../server/vercel/store.mjs";
import { executeTask } from "../server/vercel/tasks.mjs";

test("Vercel sessions negotiate direct uploads and require a guest cookie for work", async () => {
  const session = await cloudApi(new Request("https://example.test/api/session"), ["session"]);
  assert.deepEqual(await session.json(), { isolated: true, directUploads: true });
  assert.match(session.headers.get("set-cookie"), /^fileclinic_guest=[a-f0-9-]+; HttpOnly; Path=\/; SameSite=Strict/);
  const unauthorized = await cloudApi(new Request("https://example.test/api/jobs"), ["jobs"]);
  assert.equal(unauthorized.status, 401);
});

test("Vercel publishes inspected artifacts once when a queue message is redelivered", async () => {
  const session = randomUUID();
  const id = randomUUID();
  const original = Buffer.from("%PDF-1.7\n");
  let record = { value: { id, kind: "upload", status: "queued", expiresAt: Date.now() + 60_000, name: "file.pdf", bytes: original.length }, etag: "0" };
  const artifacts = new Map();
  let workerRuns = 0;
  let finish;
  let started;
  const workStarted = new Promise(resolve => { started = resolve; });
  const continueWork = new Promise(resolve => { finish = resolve; });
  const store = {
    load: async (scope, key) => {
      assert.equal(scope, session);
      assert.equal(key, id);
      return structuredClone(record);
    },
    save: async (_session, value, etag) => {
      if (etag !== record.etag) throw new BlobPreconditionFailedError();
      record = { value: structuredClone(value), etag: String(Number(etag) + 1) };
      return structuredClone(record);
    },
    get: async path => {
      assert.equal(path, blobPath(session, id, "original"));
      return { stream: new Response(original).body };
    },
    put: async (path, stream, type) => {
      assert.equal(type, "image/jpeg");
      artifacts.set(path, await new Response(stream).text());
    },
  };
  const sandboxRunner = async () => ({
    stop: async () => {},
    runStage: async ({ recordDir, files, formats, verb, accept }) => {
      workerRuns++;
      started();
      await continueWork;
      assert.equal(verb, "inspect");
      assert.deepEqual(formats, ["pdf"]);
      assert.deepEqual(await readFile(files[0]), original);
      const output = join(recordDir, "test-worker");
      await mkdir(output);
      await writeFile(join(output, "page-0.jpg"), "preview");
      return accept({ format: "pdf", bytes: original.length, pageCount: 1, warnings: [] }, output);
    },
  });
  const options = { store, sandboxRunner };
  const throttled = Object.assign(new Error("Cloud capacity"), { response: { status: 429 } });
  await assert.rejects(executeTask({ session, id }, {
    store, sandboxRunner: async () => { throw throttled; },
  }), /Cloud capacity/);
  assert.equal(record.value.status, "queued");
  assert.equal(record.value.owner, undefined);

  const task = executeTask({ session, id }, options);
  try {
    await workStarted;
    await assert.rejects(executeTask({ session, id }, options), /active lease/);
  } finally { finish(); }
  await task;
  await executeTask({ session, id }, options);
  assert.equal(workerRuns, 1);
  assert.equal(record.value.status, "complete");
  assert.equal(record.value.format, "pdf");
  assert.equal(artifacts.get(record.value.artifacts["page-0.jpg"]), "preview");
});
