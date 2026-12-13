import { issueSignedToken } from "@vercel/blob";
import { handleUploadPresigned } from "@vercel/blob/client";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { Zip, ZipPassThrough } from "fflate";
import { MAX_BYTES, MAX_FILES, operations, samples } from "../../lib/registry.mjs";
import { filename, isId, Problem, validatePlan } from "../validation.mjs";
import { blobPath, getArtifact, headArtifact, isConflict, listJobs, loadRecord, putArtifact, removeRecord, saveRecord, signedArtifact, TTL } from "./store.mjs";
import { queueTask, running } from "./tasks.mjs";

const cookie = "fileclinic_guest";
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
const json = (data, status = 200, extra = {}) => Response.json(data, { status, headers: { ...headers, ...extra } });
function missingSettings() {
  const missing = [];
  if (!process.env.BLOB_STORE_ID?.trim() && !process.env.BLOB_READ_WRITE_TOKEN?.trim()) missing.push("BLOB_STORE_ID");
  if (!process.env.CLINIC_SANDBOX_SNAPSHOT_ID?.trim()) missing.push("CLINIC_SANDBOX_SNAPSHOT_ID");
  return missing;
}

function publicRecord({ kind, plan, expiresAt, owner, leaseUntil, artifacts, ...data }) {
  if (kind === "job") {
    data.steps = data.steps.map(step => step.id === "redact" ? {
      ...step, regions: step.regions.map(({ text, ...region }) => region),
    } : step);
  }
  if (kind === "upload" && !data.format) data.format = ["pdf", "png", "webp"].includes(data.name.toLowerCase().split(".").at(-1))
    ? data.name.toLowerCase().split(".").at(-1) : "jpeg";
  return data;
}

function record(kind, state, fields) {
  return { id: randomUUID(), kind, status: state, createdAt: new Date().toISOString(), expiresAt: Date.now() + TTL, ...fields };
}

async function payload(req) {
  const body = await req.text();
  if (Buffer.byteLength(body) > 256_000) throw new Problem("Request exceeds the allowed size.", 413);
  try { return JSON.parse(body); }
  catch { throw new Problem("The request body is invalid."); }
}

async function queue(session, item, etag) {
  const saved = await saveRecord(session, { ...item, status: "queued" }, etag);
  // Replaying a timed-out publish uses the same provider-side idempotency key.
  try { await queueTask(session, item.id); }
  catch (error) {
    try { await queueTask(session, item.id); }
    catch {
      await saveRecord(session, { ...saved.value, status: "failed", error: "The cloud queue is unavailable. Try again." }, saved.etag).catch(() => {});
      throw new Problem("The cloud queue is unavailable. Try again.", 503);
    }
  }
  return publicRecord(saved.value);
}

function reportData(item) {
  const { text, ...report } = item.report;
  return { job: item.id, createdAt: item.createdAt, goal: item.goal, output: item.outputName, events: item.events, ...report };
}

async function addZip(archive, stream, name, bytes) {
  const entry = new ZipPassThrough(name);
  archive.add(entry);
  if (bytes) { entry.push(bytes, true); return; }
  for await (const chunk of stream.source) {
    entry.push(chunk);
    if (stream.output.destroyed) throw new Error("ZIP storage upload stopped.");
    if (stream.output.writableNeedDrain) await new Promise((resolve, reject) => {
      function finish(error) {
        stream.output.off("drain", drain);
        stream.output.off("close", close);
        if (error) reject(error); else resolve();
      }
      const drain = () => finish();
      const close = () => finish(new Error("ZIP storage upload stopped."));
      stream.output.once("drain", drain);
      stream.output.once("close", close);
    });
  }
  entry.push(new Uint8Array(), true);
}

async function bundle(req, session) {
  const { jobs: ids, skipped = [] } = await payload(req) ?? {};
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_FILES || ids.some(id => !isId(id)) || new Set(ids).size !== ids.length ||
      !Array.isArray(skipped) || skipped.length > MAX_FILES) throw new Problem("Choose a valid batch.");
  const jobs = await Promise.all(ids.map(id => loadRecord(session, id, "job").then(item => item.value)));
  if (jobs.some(job => running.has(job.status))) throw new Problem("Wait for the batch to finish.", 409);
  const successes = jobs.filter(job => job.status === "complete" && job.report.passed);
  const failures = jobs.filter(job => !successes.includes(job)).map(job => ({
    name: job.name, reason: job.error ?? job.report?.checks.filter(check => !check.passed).map(check => check.detail).join(" ") ?? job.status,
  }));
  for (const file of skipped) {
    if (typeof file?.name === "string" && typeof file?.reason === "string") failures.push({ name: file.name.slice(0, 120), reason: file.reason.slice(0, 300) });
  }
  const key = blobPath(session, randomUUID(), "fileclinic-batch.zip");
  const output = new PassThrough();
  const archive = new Zip((error, bytes, final) => {
    if (error) output.destroy(error);
    else { output.write(bytes); if (final) output.end(); }
  });
  const upload = putArtifact(key, Readable.toWeb(output), "application/zip", { multipart: true, abortSignal: req.signal });
  upload.catch(error => output.destroy(error));
  try {
    for (const [index, job] of successes.entries()) {
      const file = await getArtifact(job.artifacts["result." + job.plan.format]);
      if (!file?.stream) throw new Problem("A result expired. Run the batch again.", 410);
      await addZip(archive, { output, source: Readable.fromWeb(file.stream) }, "results/" + (index + 1) + "-" + job.outputName);
      await addZip(archive, null, "reports/" + (index + 1) + ".json", Buffer.from(JSON.stringify(reportData(job), null, 2)));
    }
    await addZip(archive, null, "failures.json", Buffer.from(JSON.stringify({ successful: successes.length, failures }, null, 2)));
    archive.end();
    await upload;
    return json({ url: await signedArtifact(key, true) });
  } catch (error) {
    output.destroy();
    await upload.catch(() => {});
    throw error;
  }
}

export async function cloudApi(req, parts) {
  const [route, id, action, leaf, ...rest] = parts ?? [];
  try {
    if (rest.length) throw new Problem("Endpoint not found.", 404);
    if (route === "health" && req.method === "GET") {
      const missing = missingSettings();
      return json({ ready: missing.length === 0, isolated: true, runtime: "vercel", missing }, missing.length ? 503 : 200);
    }
    if (req.method !== "GET" && req.headers.get("sec-fetch-site") === "cross-site") throw new Problem("Cross-site requests are unsupported.", 403);
    const raw = (req.headers.get("cookie") ?? "").split(";").map(part => part.trim()).find(part => part.startsWith(cookie + "="))?.slice(cookie.length + 1);
    if (route === "session" && req.method === "GET") return json({ isolated: true, directUploads: true }, 200, isId(raw) ? {} : {
      "Set-Cookie": cookie + "=" + randomUUID() + "; HttpOnly; Path=/; SameSite=Strict; Max-Age=86400" + (process.env.VERCEL ? "; Secure" : ""),
    });
    if (!isId(raw)) throw new Problem("Your guest session expired. Refresh to continue.", 401);
    const missing = missingSettings();
    if (missing.length) throw new Problem("Deployment is missing " + missing.join(" and ") + ".", 503);
    const session = raw;

    if (route === "uploads" && req.method === "POST" && id === "init" && !action) {
      const { name, size } = await payload(req) ?? {};
      if (!Number.isInteger(size) || size < 1) throw new Problem("Choose a nonempty file.");
      if (size > MAX_BYTES) throw new Problem("Each file must be 30 MB or smaller.", 413);
      const item = record("upload", "uploading", { name: filename(typeof name === "string" ? encodeURIComponent(name) : ""), bytes: size });
      await saveRecord(session, item);
      return json({ id: item.id, path: blobPath(session, item.id, "original") }, 201);
    }
    if (route === "uploads" && req.method === "POST" && id === "token" && !action) {
      const body = await payload(req);
      return json(await handleUploadPresigned({
        request: req, body,
        getSignedToken: async (path, clientPayload) => {
          const { value } = await loadRecord(session, clientPayload, "upload");
          if (value.status !== "uploading" || path !== blobPath(session, value.id, "original")) throw new Problem("Upload target is unavailable.", 403);
          const validUntil = Date.now() + 600_000;
          const constraints = { maximumSizeInBytes: value.bytes, allowedContentTypes: ["application/octet-stream"], validUntil };
          const token = await issueSignedToken({ pathname: path, operations: ["put"], ...constraints });
          return { token, urlOptions: { ...constraints, access: "private",
            addRandomSuffix: false, allowOverwrite: false, ttlDays: 1, cacheControlMaxAge: 60 } };
        },
      }));
    }
    if (route === "uploads" && req.method === "POST" && action === "complete" && !leaf) {
      const { value, etag } = await loadRecord(session, id, "upload");
      if (value.status !== "uploading") return json(publicRecord(value), 202);
      const info = await headArtifact(blobPath(session, id, "original")).catch(() => null);
      if (!info || info.size !== value.bytes) throw new Problem("The upload did not finish. Try uploading it again.", 409);
      return json(await queue(session, value, etag), 202);
    }
    if (route === "samples" && req.method === "POST" && !action) {
      const sample = samples.find(item => item.key === id);
      if (!sample) throw new Problem("Sample not found.", 404);
      const files = await Promise.all(sample.files.map(async name => {
        const bytes = await readFile(resolve("samples", name));
        const item = record("upload", "queued", { name, bytes: bytes.length });
        await putArtifact(blobPath(session, item.id, "original"), bytes, "application/octet-stream");
        return queue(session, item);
      }));
      return json(files, 202);
    }
    if (route === "jobs" && !id) {
      if (req.method === "GET") return json((await listJobs(session)).map(item => ({
        ...publicRecord(item), report: item.report ? { ...item.report, text: "" } : undefined,
      })));
      if (req.method === "POST") {
        const { uploadIds, goal, steps } = await payload(req) ?? {};
        if (!Array.isArray(uploadIds) || !uploadIds.length || uploadIds.length > MAX_FILES || uploadIds.some(id => !isId(id)) ||
            new Set(uploadIds).size !== uploadIds.length) throw new Problem("Choose up to ten distinct inspected files.");
        const inputs = await Promise.all(uploadIds.map(id => loadRecord(session, id, "upload").then(item => item.value)));
        const plan = validatePlan(goal, steps, inputs);
        const approved = plan.steps.find(step => step.id === "redact")?.regions;
        if (approved) plan.unselected = inputs[0].analysis.regions.filter(region => !approved.some(item => item.id === region.id ||
          (item.page === region.page && item.box[0] <= region.box[0] && item.box[1] <= region.box[1] &&
            item.box[2] >= region.box[2] && item.box[3] >= region.box[3]))).length;
        const item = record("job", "queued", {
          uploadIds, goal, steps: plan.steps, plan, name: inputs.length === 1 ? inputs[0].name : "Combined document",
          events: [{ stage: "queue", state: "running", time: new Date().toISOString() }],
        });
        return json(await queue(session, item), 202);
      }
    }
    if (route === "bundle" && req.method === "POST" && !id) return await bundle(req, session);
    if (["jobs", "uploads"].includes(route) && id) {
      const kind = route === "jobs" ? "job" : "upload";
      const { value, etag } = await loadRecord(session, id, kind);
      if (req.method === "GET") {
        if (!action) return json(publicRecord(value));
        if (value.status !== "complete") throw new Problem("The output is not ready.", 409);
        if (action === "pages" && /^(0|[1-9][0-9]?)$/.test(leaf ?? "")) {
          const key = value.artifacts?.["page-" + leaf + ".jpg"];
          if (!key) throw new Problem("Page preview not found.", 404);
          return new Response(null, { status: 302, headers: { ...headers, Location: await signedArtifact(key) } });
        }
        if (action === "download" && !leaf) {
          const key = kind === "upload" ? blobPath(session, id, "original") : value.artifacts?.["result." + value.plan.format];
          if (!key) throw new Problem("The output expired.", 404);
          return new Response(null, { status: 302, headers: { ...headers, Location: await signedArtifact(key, true) } });
        }
        if (kind === "job" && !leaf && ["report.txt", "report.json"].includes(action)) {
          const report = reportData(value);
          const attachment = { ...headers, "Content-Disposition": 'attachment; filename="fileclinic-' + action + '"' };
          if (action === "report.json") return Response.json(report, { headers: attachment });
          const text = ["FileClinic verification", "Result: " + (report.passed ? "Goal met" : "Needs review"), "Output: " + report.output, "",
            ...report.checks.map(check => (check.passed ? "PASS" : "REVIEW") + " — " + check.label + ". " + check.detail),
            "Visual quality: " + report.quality, ...report.warnings,
            ...report.operations.map(step => operations[step.id].title + " — " + JSON.stringify(step.settings) + " — " + JSON.stringify(step.tools)),
          ].join("\n");
          return new Response(text, { headers: { ...attachment, "Content-Type": "text/plain; charset=utf-8" } });
        }
      }
      if (kind === "job" && req.method === "POST" && action === "cancel" && !leaf) {
        if (!running.has(value.status)) return json(publicRecord(value));
        const canceled = { ...value, status: "canceled", error: "Canceled. Your original files are still available." };
        await saveRecord(session, canceled, etag);
        return json(publicRecord(canceled));
      }
      if (kind === "job" && req.method === "DELETE" && !action) {
        if (running.has(value.status)) throw new Problem("Cancel this job before deleting it.", 409);
        await removeRecord(session, id);
        return json({ deleted: true });
      }
    }
    throw new Problem("Endpoint not found.", 404);
  } catch (error) {
    if (error instanceof Problem) return json({ error: error.message }, error.status);
    if (isConflict(error)) return json({ error: "This file changed while you were working. Try again." }, 409);
    console.warn("FileClinic cloud request failed", error.name);
    return json({ error: "FileClinic could not finish this request." }, 500);
  }
}
