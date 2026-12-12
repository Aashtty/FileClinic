import express from "express";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, copyFile, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Zip, ZipPassThrough } from "fflate";
import { MAX_BYTES, MAX_FILES, operations, samples } from "../lib/registry.mjs";
import { createQueue } from "./queue.mjs";
import { acceptOutput, cleanOrphanWorkers, copyPreviews, localDevelopment, ROOT, runStage } from "./runner.mjs";
import { filename, isId, Problem, sniff, validatePlan } from "./validation.mjs";

const app = express();
const ttl = Number(process.env.CLINIC_TTL_MS ?? 86_400_000);
const pending = new Set(["queued", "running"]);
const active = new Map();
const locks = new Map();
const cookie = "fileclinic_guest";
const routes = new Map([["uploads", "upload"], ["jobs", "job"]]);
const mime = { pdf: "application/pdf", png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };
const concurrency = 2;
const time = () => new Date().toISOString();
const directory = (session, id) => join(ROOT, session, id);
const recordPath = (session, id) => join(directory(session, id), "record.json");
const expiry = () => Date.now() + ttl;
let stopping = false;

await mkdir(ROOT, { recursive: true, mode: 0o700 });
await chmod(ROOT, 0o700);
await cleanOrphanWorkers();
const queue = await createQueue();

function sessionLock(session, task) {
  const previous = locks.get(session) ?? Promise.resolve();
  const promise = previous.catch(() => {}).then(task);
  locks.set(session, promise);
  return promise.finally(() => { if (locks.get(session) === promise) locks.delete(session); });
}

async function write(session, record) {
  const target = recordPath(session, record.id);
  const temporary = target + "." + randomUUID();
  await writeFile(temporary, JSON.stringify(record), { mode: 0o600 });
  await rename(temporary, target);
  return record;
}

async function read(session, id, kind) {
  if (!isId(session) || !isId(id)) throw new Problem("File or job not found.", 404);
  const record = await readFile(recordPath(session, id), "utf8")
    .then(JSON.parse)
    .catch(error => { if (error.code === "ENOENT") throw new Problem("File or job not found or expired.", 404); throw error; });
  if ((kind && record.kind !== kind) || (record.expiresAt < Date.now() && !pending.has(record.status))) throw new Problem("File or job not found or expired.", 404);
  return record;
}

async function records(session, kind) {
  const entries = await readdir(join(ROOT, session)).catch(error => error.code === "ENOENT" ? [] : Promise.reject(error));
  const values = await Promise.all(entries.filter(isId).map(id => read(session, id, kind).catch(error => error.status === 404 ? null : Promise.reject(error))));
  return values.filter(Boolean);
}

function publicRecord(record) {
  const { kind, plan, expiresAt, ...data } = record;
  if (kind === "job") {
    data.steps = data.steps.map(step => step.id === "redact" ? { ...step, regions: step.regions.map(({ text, ...region }) => region) } : step);
  }
  return data;
}

async function createRecord(session, kind, fields) {
  const record = { ...fields, id: randomUUID(), kind, status: "queued", createdAt: time(), expiresAt: expiry() };
  await mkdir(directory(session, record.id), { recursive: true, mode: 0o700 });
  return record;
}

async function enqueue(session, record) {
  await write(session, record);
  try { await queue.push({ session, id: record.id }); }
  catch (error) { await rm(directory(session, record.id), { recursive: true, force: true }); throw error; }
  return publicRecord(record);
}

async function receive(source, target, expected) {
  if (!Number.isInteger(expected) || expected < 1) throw new Problem("Send a nonempty file with its content length.");
  if (expected > MAX_BYTES) throw new Problem("Each file must be 30 MB or smaller.", 413);
  let bytes = 0;
  const handle = await open(target, "wx", 0o600);
  try {
    for await (const chunk of source) {
      bytes += chunk.length;
      if (bytes > MAX_BYTES) throw new Problem("Each file must be 30 MB or smaller.", 413);
      await handle.writeFile(chunk);
    }
  } finally { await handle.close(); }
  if (bytes !== expected) throw new Problem("The upload ended early. Send the entire file again.");
  return bytes;
}

async function signature(path) {
  const handle = await open(path, "r");
  try {
    const header = Buffer.alloc(16);
    const { bytesRead } = await handle.read(header, 0, 16, 0);
    return sniff(header.subarray(0, bytesRead));
  } finally { await handle.close(); }
}

const original = (session, id) => join(directory(session, id), "original");
const resultPath = (session, item) => join(directory(session, item.id), "result." + item.plan.format);
const api = task => (req, res, next) => Promise.resolve(task(req, res, next)).catch(next);

app.disable("x-powered-by");
app.use((req, res, next) => {
  res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.get("sec-fetch-site") === "cross-site") {
    return next(new Problem("Cross-site requests are unsupported.", 403));
  }
  const value = (req.get("cookie") ?? "").split(";").map(field => field.trim()).find(field => field.startsWith(cookie + "="))?.slice(cookie.length + 1);
  if (isId(value)) req.session = value;
  else if (req.path === "/session") {
    req.session = randomUUID();
    res.cookie(cookie, req.session, { httpOnly: true, sameSite: "strict", secure: process.env.CLINIC_SECURE_COOKIE === "1", path: "/", maxAge: 86_400_000 });
  } else if (req.path !== "/health") return next(new Problem("Your guest session expired. Refresh to continue.", 401));
  next();
});
app.use(express.json({ limit: "256kb" }));
app.get("/health", (_req, res) => res.json({ ready: true, isolated: !localDevelopment }));
app.get("/session", (_req, res) => res.json({ isolated: !localDevelopment }));

app.post("/uploads", api(async (req, res) => {
  if (!req.is("application/octet-stream")) throw new Problem("Send the file as a binary upload.", 415);
  const upload = await createRecord(req.session, "upload", { name: filename(req.get("x-filename")) });
  const path = original(req.session, upload.id);
  try {
    upload.bytes = await receive(req, path, Number(req.get("content-length")));
    upload.format = await signature(path);
    res.status(202).json(await enqueue(req.session, upload));
  } catch (error) { await rm(directory(req.session, upload.id), { recursive: true, force: true }); throw error; }
}));

app.post("/samples/:key", api(async (req, res) => {
  const sample = samples.find(item => item.key === req.params.key);
  if (!sample) throw new Problem("Sample not found.", 404);
  const uploads = [];
  for (const name of sample.files) {
    const source = resolve("samples", name);
    const upload = await createRecord(req.session, "upload", { name });
    try {
      upload.format = await signature(source);
      const path = original(req.session, upload.id);
      await copyFile(source, path);
      upload.bytes = (await open(path, "r").then(async handle => { try { return await handle.stat(); } finally { await handle.close(); } })).size;
      uploads.push(await enqueue(req.session, upload));
    } catch (error) {
      await rm(directory(req.session, upload.id), { recursive: true, force: true });
      throw error;
    }
  }
  res.status(202).json(uploads);
}));

app.get("/jobs", api(async (req, res) => {
  const jobs = await records(req.session, "job");
  res.json(jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(job => ({
    ...publicRecord(job), report: job.report ? { ...job.report, text: "" } : undefined,
  })));
}));

for (const [route, kind] of routes) {
  app.get("/" + route + "/:id", api(async (req, res) => res.json(publicRecord(await read(req.session, req.params.id, kind)))));
  app.get("/" + route + "/:id/pages/:page", api(async (req, res, next) => {
    const item = await read(req.session, req.params.id, kind);
    const page = Number(req.params.page);
    const analysis = kind === "upload" ? item.analysis : item.report?.analysis;
    if (item.status !== "complete" || !Number.isInteger(page) || page < 0 || page >= analysis.pageCount) throw new Problem("Page preview not found.", 404);
    res.type("jpeg").sendFile(join(directory(req.session, item.id), "page-" + page + ".jpg"), error => { if (error) next(error); });
  }));
}

app.get("/uploads/:id/download", api(async (req, res, next) => {
  const upload = await read(req.session, req.params.id, "upload");
  if (upload.status !== "complete") throw new Problem("Original download is not ready.", 409);
  res.type(mime[upload.format]).download(original(req.session, upload.id), upload.name, error => { if (error) next(error); });
}));

app.post("/jobs", api(async (req, res) => {
  const { uploadIds, goal, steps } = req.body ?? {};
  if (!Array.isArray(uploadIds) || !uploadIds.length || uploadIds.length > MAX_FILES || uploadIds.some(id => !isId(id)) ||
      new Set(uploadIds).size !== uploadIds.length) throw new Problem("Choose up to ten distinct inspected files.");
  const job = await sessionLock(req.session, async () => {
    const inputs = await Promise.all(uploadIds.map(id => read(req.session, id, "upload")));
    const plan = validatePlan(goal, steps, inputs);
    const approved = plan.steps.find(step => step.id === "redact")?.regions;
    if (approved) {
      plan.unselected = inputs[0].analysis.regions.filter(region => !approved.some(item => item.id === region.id ||
        (item.page === region.page && item.box[0] <= region.box[0] && item.box[1] <= region.box[1] &&
          item.box[2] >= region.box[2] && item.box[3] >= region.box[3]))).length;
    }
    const record = await createRecord(req.session, "job", {
      name: inputs.length === 1 ? inputs[0].name : "Combined document",
      uploadIds, goal, steps: plan.steps, plan, events: [{ stage: "queue", state: "running", time: time() }],
    });
    for (const input of inputs) {
      await write(req.session, { ...input, expiresAt: record.expiresAt + 1000 });
    }
    return enqueue(req.session, record);
  });
  res.status(202).json(job);
}));

app.post("/jobs/:id/cancel", api(async (req, res) => {
  const canceled = await sessionLock(req.session, async () => {
    const item = await read(req.session, req.params.id, "job");
    if (!pending.has(item.status)) return item;
    active.get(item.id)?.controller.abort(new Error("Job canceled"));
    return write(req.session, { ...item, status: "canceled", error: "Canceled. Your original files are still available." });
  });
  res.json(publicRecord(canceled));
}));

app.delete("/jobs/:id", api(async (req, res) => {
  await sessionLock(req.session, async () => {
    const item = await read(req.session, req.params.id, "job");
    if (pending.has(item.status) || active.has(item.id)) throw new Problem("Cancel this job and wait for processing to stop before deleting it.", 409);
    const others = (await records(req.session, "job")).filter(other => other.id !== item.id);
    await rm(directory(req.session, item.id), { recursive: true, force: true });
    for (const id of item.uploadIds) {
      if (!others.some(other => other.uploadIds.includes(id))) await rm(directory(req.session, id), { recursive: true, force: true });
    }
  });
  res.json({ deleted: true });
}));

async function finished(session, id) {
  const job = await read(session, id, "job");
  if (job.status !== "complete") throw new Problem("The output is not ready.", 409);
  return job;
}

app.get("/jobs/:id/download", api(async (req, res, next) => {
  const job = await finished(req.session, req.params.id);
  res.type(mime[job.plan.format]).download(resultPath(req.session, job), job.outputName, error => { if (error) next(error); });
}));

function reportData(job) {
  const { text, ...report } = job.report;
  return { job: job.id, createdAt: job.createdAt, goal: job.goal, output: job.outputName, events: job.events, ...report };
}
app.get("/jobs/:id/report.json", api(async (req, res) => {
  const job = await finished(req.session, req.params.id);
  res.attachment("fileclinic-verification.json").json(reportData(job));
}));
app.get("/jobs/:id/report.txt", api(async (req, res) => {
  const job = await finished(req.session, req.params.id);
  const report = reportData(job);
  const lines = [
    "FileClinic verification", "Result: " + (report.passed ? "Goal met" : "Needs review"), "Output: " + report.output,
    "", ...report.checks.map(check => (check.passed ? "PASS" : "REVIEW") + " — " + check.label + ". " + check.detail),
    "", "Visual quality: " + report.quality,
    ...report.measurements.map(entry => entry.label + ": " + entry.bytes + " bytes"),
    "", "Operations:", ...report.operations.map(step => operations[step.id].title + " — " + JSON.stringify(step.settings) + " — " + JSON.stringify(step.tools)),
    "", "Verification tools: " + JSON.stringify(report.analysis.tools), ...report.warnings.map(warning => "Review: " + warning),
  ];
  res.attachment("fileclinic-verification.txt").type("text/plain").send(lines.join("\n") + "\n");
}));

app.post("/bundle", api(async (req, res) => {
  const ids = req.body?.jobs;
  const skipped = req.body?.skipped ?? [];
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_FILES || ids.some(id => !isId(id)) || new Set(ids).size !== ids.length ||
      !Array.isArray(skipped) || skipped.length > MAX_FILES) throw new Problem("Choose a valid batch.");
  const jobs = await Promise.all(ids.map(id => read(req.session, id, "job")));
  if (jobs.some(job => pending.has(job.status))) throw new Problem("Wait for the batch to finish.", 409);
  const successes = jobs.filter(job => job.status === "complete" && job.report.passed);
  const failures = jobs.filter(job => !successes.includes(job)).map(job => ({
    name: job.name, reason: job.error ?? job.report?.checks.filter(check => !check.passed).map(check => check.detail).join(" ") ?? job.status,
  }));
  for (const skippedFile of skipped) {
    if (typeof skippedFile?.name === "string" && typeof skippedFile?.reason === "string") failures.push({
      name: filename(encodeURIComponent(skippedFile.name.slice(0, 120))), reason: skippedFile.reason.slice(0, 300),
    });
  }
  res.attachment("fileclinic-batch.zip");
  const zip = new Zip((error, data, final) => {
    if (error) res.destroy(error);
    else if (!res.destroyed) { res.write(data); if (final) res.end(); }
  });
  for (const [index, job] of successes.entries()) {
    const entry = new ZipPassThrough("results/" + (index + 1) + "-" + job.outputName);
    zip.add(entry);
    for await (const bytes of createReadStream(resultPath(req.session, job))) {
      if (res.destroyed) return;
      entry.push(bytes);
      if (res.writableNeedDrain && !res.destroyed) {
        await new Promise(resolve => {
          function complete() {
            res.off("drain", complete);
            res.off("close", complete);
            resolve();
          }
          res.once("drain", complete);
          res.once("close", complete);
        });
      }
    }
    entry.push(new Uint8Array(), true);
    const report = new ZipPassThrough("reports/" + (index + 1) + ".json");
    zip.add(report);
    report.push(Buffer.from(JSON.stringify(reportData(job), null, 2)), true);
  }
  const errors = new ZipPassThrough("failures.json");
  zip.add(errors);
  errors.push(Buffer.from(JSON.stringify({ successful: successes.length, failures }, null, 2)), true);
  zip.end();
}));

app.use((_req, _res, next) => next(new Problem("Endpoint not found.", 404)));
app.use((error, _req, res, _next) => {
  if (res.headersSent) { res.destroy(); return; }
  const status = error instanceof Problem ? error.status : error.status === 413 ? 413 : error.status === 400 ? 400 : 500;
  if (status === 500) console.warn("Coordinator request failed", error.code ?? error.name);
  res.status(status).json({ error: error instanceof Problem ? error.message : status === 413 ? "Request exceeds the allowed size." : status === 400 ? "The request body is invalid." : "FileClinic could not complete this request." });
});

async function update(session, id, change, signal) {
  return sessionLock(session, async () => {
    signal.throwIfAborted();
    const record = await read(session, id);
    if (!pending.has(record.status)) throw new Error("Job no longer active");
    return write(session, { ...record, ...change(record) });
  });
}

async function processUpload(session, upload, signal) {
  const recordDir = directory(session, upload.id);
  const analysis = await runStage({
    recordDir, verb: "inspect", kind: upload.format === "pdf" ? "pdf" : "image",
    files: [original(session, upload.id)], formats: [upload.format], signal,
    accept: async (data, output) => {
      if (data.format !== upload.format || data.bytes !== upload.bytes) throw new Problem("File analysis did not match the uploaded file.");
      await copyPreviews(output, recordDir, data.pageCount);
      return data;
    },
  });
  const extension = upload.name.toLowerCase().split(".").at(-1);
  if (upload.name.includes(".") && extension !== upload.format && !(extension === "jpg" && upload.format === "jpeg")) {
    analysis.warnings.push("The file extension differs from its " + analysis.signature + " signature. FileClinic used the decoded format.");
  }
  await update(session, upload.id, () => ({ status: "complete", analysis, expiresAt: expiry() }), signal);
}

async function processJob(session, job, signal) {
  const inputs = await Promise.all(job.uploadIds.map(id => read(session, id, "upload")));
  const recordDir = directory(session, job.id);
  const event = (stage, state, exitCode) => update(session, job.id, current => ({
    events: [...current.events, { stage, state, time: time(), exitCode }],
  }), signal);
  await event("queue", "done");
  let formats = inputs.map(item => item.format);
  let files = inputs.map(item => original(session, item.id));
  const qualities = new Set();
  const measurements = [], finishedSteps = [], warnings = [], intermediates = [];
  let runningStage;
  try {
    for (const [index, step] of job.steps.entries()) {
      runningStage = step.id;
      await event(step.id, "running");
      const kind = step.id === "combine" || step.id === "ocr" || step.format === "pdf" || formats[0] === "pdf" ? "pdf" : "image";
      const format = ["combine", "ocr"].includes(step.id) ? "pdf" : step.id === "convert" ? step.format : formats[0];
      const target = join(recordDir, "intermediate-" + index + "." + format);
      intermediates.push(target);
      const data = await runStage({
        recordDir, verb: "operate", kind, files, formats, settings: step, outputFormat: format, signal,
        accept: async (details, output) => {
          await acceptOutput(join(output, "result." + format), target, format);
          return details;
        },
      });
      formats = [format];
      files = [target];
      if (data.quality && !["Existing encoding retained", "Original encoding"].includes(data.quality)) qualities.add(data.quality);
      warnings.push(...data.warnings);
      measurements.push(...data.measurements);
      const { id, regions, ...recordedSettings } = step;
      if (regions) recordedSettings.regions = regions.map(({ text, ...region }) => region);
      finishedSteps.push({ id, settings: recordedSettings, tools: data.tools });
      await event(step.id, "done", 0);
    }
    runningStage = "verify";
    await event("verify", "running");
    const report = await runStage({
      recordDir, verb: "verify", kind: formats[0] === "pdf" ? "pdf" : "image", files, formats, plan: job.plan, signal,
      accept: async (data, output) => {
        if (data.analysis.format !== job.plan.format || !Array.isArray(data.checks) || data.passed !== data.checks.every(check => check.passed === true)) {
          throw new Problem("Independent verification did not return valid checks.");
        }
        await copyPreviews(output, recordDir, data.analysis.pageCount);
        return data;
      },
    });
    if (job.goal === "privacy" && !job.steps.some(step => step.id === "redact")) {
      report.warnings.push("Only hidden metadata was cleared. Review visible information before sharing.");
    }
    await copyFile(files[0], resultPath(session, job));
    await event("verify", "done", 0);
    const name = basename(job.name, job.name.includes(".") ? "." + job.name.split(".").at(-1) : "").replace(/[<>:"|?*]/g, "-");
    await update(session, job.id, () => ({
      status: "complete", outputName: (name || "file") + "-prepared." + (job.plan.format === "jpeg" ? "jpg" : job.plan.format),
      report: { ...report, operations: finishedSteps, quality: [...qualities].join(" · ") || "Original visual encoding retained", measurements, warnings: [...new Set([...warnings, ...report.warnings])] },
    }), signal);
  } catch (error) {
    await rm(resultPath(session, job), { force: true });
    for (const file of await readdir(recordDir)) {
      if (/^page-[0-9]+\.jpg$/.test(file)) await rm(join(recordDir, file), { force: true });
    }
    if (!signal.aborted && runningStage) {
      await update(session, job.id, current => ({
        events: [...current.events, { stage: runningStage, state: "failed", time: time(), exitCode: error.exitCode ?? null }],
      }), signal).catch(() => {});
    }
    throw error;
  } finally {
    for (const path of intermediates) await rm(path, { force: true });
  }
}

async function execute(task, controller) {
  const { session, id } = task;
  const { signal } = controller;
  try {
    const value = await update(session, id, record => ({
      status: "running", ...(record.kind === "job" ? { events: [{ stage: "queue", state: "running", time: time() }] } : {}),
    }), signal);
    const folder = directory(session, id);
    for (const entry of await readdir(folder)) {
      if (entry.startsWith("stage-") || entry.startsWith("intermediate-")) await rm(join(folder, entry), { recursive: true, force: true });
    }
    if (value.kind === "upload") await processUpload(session, value, signal);
    else await processJob(session, value, signal);
  } catch (error) {
    if (!signal.aborted) await sessionLock(session, async () => {
      const record = await read(session, id);
      if (pending.has(record.status)) {
        await write(session, {
          ...record, status: "failed",
          error: error instanceof Problem ? error.message : "FileClinic could not complete this stage. Try a new job.",
        });
        console.warn("Processing stage failed", id, error.exitCode ?? error.code ?? error.name);
      }
    }).catch(() => {});
  }
}

async function consume() {
  while (!stopping) {
    let task;
    try { task = await queue.take(); } catch { await delay(1500); continue; }
    if (!task) { await delay(280); continue; }
    const controller = new AbortController();
    const work = execute(task, controller);
    active.set(task.id, { controller, work });
    try { await work; }
    finally {
      active.delete(task.id);
      if (!stopping) await queue.done(task).catch(() => {});
    }
  }
}

async function reap() {
  const sessions = await readdir(ROOT);
  for (const session of sessions.filter(isId)) {
    await sessionLock(session, async () => {
      const folder = join(ROOT, session);
      const entries = await readdir(folder).catch(() => []);
      for (const id of entries.filter(isId)) {
        if (active.has(id)) continue;
        const path = recordPath(session, id);
        const record = await readFile(path, "utf8").then(JSON.parse).catch(() => null);
        const itemDir = directory(session, id);
        const createdAt = record ? undefined : await stat(itemDir).then(info => info.mtimeMs).catch(() => undefined);
        const expiresAt = record?.expiresAt ?? (createdAt === undefined ? Infinity : createdAt + ttl);
        if (expiresAt < Date.now()) await rm(itemDir, { recursive: true, force: true });
      }
    });
  }
}
await reap();
const reaper = setInterval(() => reap().catch(() => console.warn("Guest file expiry check failed.")), 60_000);
const consumers = Array.from({ length: concurrency }, consume);
const server = app.listen(Number(process.env.PORT ?? 4100), process.env.CLINIC_LISTEN ?? "127.0.0.1", () => {
  console.log("FileClinic coordinator ready (" + (localDevelopment ? "local development" : "Docker workers") + ")");
});
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, async () => {
  stopping = true;
  clearInterval(reaper);
  server.close();
  server.closeAllConnections();
  for (const { controller } of active.values()) controller.abort(new Error("Coordinator stopping"));
  await Promise.allSettled(consumers);
  await queue.close();
});
