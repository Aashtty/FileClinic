import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { send } from "@vercel/queue";
import { createProcessor } from "../processing.mjs";
import { isId, Problem } from "../validation.mjs";
import { blobPath, deleteArtifacts, getArtifact, isConflict, loadRecord, putArtifact, saveRecord, TTL } from "./store.mjs";

const topic = "fileclinic-work-v1";
export const running = new Set(["queued", "running"]);
export const mime = { pdf: "application/pdf", png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };
export const queueTask = (session, id) => send(topic, { session, id }, { idempotencyKey: session + ":" + id, retentionSeconds: 3600 });

export async function executeTask(message, { sandboxRunner, store, deliveryCount = 1 } = {}) {
  const { load = loadRecord, save = saveRecord, put = putArtifact, get = getArtifact, remove = deleteArtifacts } = store ?? {};
  const { session, id } = message ?? {};
  if (!isId(session) || !isId(id)) return;
  const loadCurrent = () => load(session, id);
  let current = await loadCurrent().catch(error => {
    if (error.status === 404) return null;
    throw error;
  });
  if (!current || !running.has(current.value.status)) return;
  if (current.value.status === "running" && current.value.leaseUntil > Date.now()) {
    throw new Error("Worker still has an active lease.");
  }
  const owner = randomUUID();
  try {
    current = await save(session, {
      ...current.value, status: "running", owner, leaseUntil: Date.now() + 300_000,
      ...(current.value.kind === "job" ? { events: [{ stage: "queue", state: "running", time: new Date().toISOString() }] } : {}),
    }, current.etag);
  } catch (error) {
    if (!isConflict(error)) throw error;
    const latest = await loadCurrent();
    if (latest.value.status === "running") throw new Error("Worker lease was claimed.");
    return;
  }
  const root = await mkdtemp(join(tmpdir(), "fileclinic-"));
  const folder = join(/* turbopackIgnore: true */ root, id);
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(265_000)]);
  const artifacts = [];
  let worker, published = false, polling = false;
  const canceled = () => new Problem("This job was canceled.", 409);
  const check = setInterval(async () => {
    if (polling || signal.aborted) return;
    polling = true;
    try {
      const latest = await loadCurrent();
      if (latest.value.owner !== owner || latest.value.status === "canceled") controller.abort(canceled());
    } catch (error) {
      if (error.status === 404) controller.abort(canceled());
    } finally { polling = false; }
  }, 4000);

  const expiry = () => current.value.expiresAt;
  const directory = (_session, recordId) => join(root, recordId);
  const read = async (_session, recordId, kind) => (await load(session, recordId, kind)).value;
  async function download(recordId) {
    const response = await get(blobPath(session, recordId, "original"));
    if (!response?.stream) throw new Problem("An input expired. Upload it again.", 410);
    const target = directory(session, recordId);
    await mkdir(target, { recursive: true });
    await pipeline(Readable.fromWeb(response.stream), createWriteStream(join(target, "original")), { signal });
  }
  async function update(_session, _id, change) {
    signal.throwIfAborted();
    const fields = change(current.value);
    if (fields.status === "complete") {
      const count = fields.analysis?.pageCount ?? fields.report.analysis.pageCount;
      const uploads = Array.from({ length: count }, (_, i) => ["page-" + i + ".jpg", "page-" + i + ".jpg", "image/jpeg"]);
      if (current.value.kind === "job") uploads.push(["result." + current.value.plan.format, fields.outputName, mime[current.value.plan.format]]);
      fields.artifacts = {};
      for (const [local, leaf, type] of uploads) {
        const key = blobPath(session, id, "output/" + owner + "/" + leaf);
        const path = join(/* turbopackIgnore: true */ folder, local);
        const { size } = await stat(/* turbopackIgnore: true */ path);
        fields.artifacts[local] = key;
        artifacts.push(key);
        await put(key, Readable.toWeb(createReadStream(/* turbopackIgnore: true */ path)), type, { multipart: size > 5_000_000, abortSignal: signal });
      }
    }
    current = await save(session, { ...current.value, ...fields }, current.etag);
    if (fields.status === "complete") published = true;
    return current.value;
  }
  try {
    await mkdir(folder, { recursive: true });
    for (const recordId of current.value.uploadIds ?? [id]) await download(recordId);
    const createRunner = sandboxRunner ?? (await import("./sandbox.mjs")).sandboxRunner;
    try { worker = await createRunner(signal); }
    catch (error) {
      if (error.response?.status === 429 && deliveryCount < 4) {
        const { owner: _owner, leaseUntil: _lease, ...rest } = current.value;
        current = await save(session, { ...rest, status: "queued" }, current.etag);
      }
      throw error;
    }
    const processor = createProcessor({ directory, read, update, runStage: worker.runStage, expiry });
    if (current.value.kind === "upload") await processor.processUpload(session, current.value, signal);
    else await processor.processJob(session, current.value, signal);
  } catch (error) {
    if (current.value.status === "queued") throw error;
    const latest = await loadCurrent().catch(failure => {
      if (failure.status === 404) return null;
      throw failure;
    });
    if (latest?.value.owner === owner && running.has(latest.value.status)) {
      let message = "The cloud worker could not finish. Try again.";
      if (signal.reason?.name === "TimeoutError") message = "This job exceeded the cloud worker time limit.";
      else if (error.response?.status === 429) message = "The cloud worker is busy. Try again in a minute.";
      else if (error instanceof Problem) message = error.message;
      await save(session, { ...latest.value, status: "failed", error: message }, latest.etag).catch(failure => {
        if (!isConflict(failure)) throw failure;
      });
    }
  } finally {
    clearInterval(check);
    if (worker) await worker.stop().catch(() => {});
    // A write may have reached Blob even if its response was lost.
    if (!published && artifacts.length) {
      const persisted = await loadCurrent().catch(error => error.status === 404 ? null : undefined);
      if (persisted !== undefined && (!persisted || persisted.value.status !== "complete" || persisted.value.owner !== owner)) {
        await remove(artifacts).catch(() => {});
      }
    }
    await rm(root, { recursive: true, force: true });
  }
}
