import { basename, join } from "node:path";
import { copyFile, open, readdir, rm } from "node:fs/promises";
import { Problem, sniff } from "./validation.mjs";
import { acceptOutput, copyPreviews } from "./worker-contract.mjs";

async function readSignature(path) {
  const handle = await open(path, "r");
  try {
    const bytes = Buffer.alloc(16);
    const { bytesRead } = await handle.read(bytes, 0, 16, 0);
    return bytes.subarray(0, bytesRead);
  } finally { await handle.close(); }
}

const time = () => new Date().toISOString();

export function createProcessor({ directory, read, update, runStage, expiry }) {
  const original = (session, id) => join(directory(session, id), "original");
  const resultPath = (session, item) => join(directory(session, item.id), "result." + item.plan.format);
  async function processUpload(session, upload, signal) {
    const recordDir = directory(session, upload.id);
    // Cloud uploads are classified after the browser has written the private Blob.
    if (!upload.format) upload.format = sniff(await readSignature(original(session, upload.id)));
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
    await update(session, upload.id, () => ({ status: "complete", format: upload.format, analysis, expiresAt: expiry() }), signal);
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
        if (index > 0) await rm(files[0], { force: true });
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
  return { processUpload, processJob };
}
