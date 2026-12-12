import assert from "node:assert/strict";
import test from "node:test";
import { readFile, readdir, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { unzipSync } from "fflate";

const base = process.env.CLINIC_TEST_URL;
const canOcr = process.env.CLINIC_TEST_OCR === "1";
const exec = promisify(execFile);

async function guest(url = base) {
  const session = await fetch(url + "/session");
  assert.ok(session.ok, "guest session");
  const cookie = session.headers.get("set-cookie").split(";")[0];
  async function fetchApi(path, init = {}) {
    return fetch(url + path, { ...init, headers: { ...init.headers, Cookie: cookie } });
  }
  async function json(path, body, method) {
    const response = await fetchApi(path, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json();
    assert.ok(response.ok, path + " " + JSON.stringify(result));
    return result;
  }
  async function wait(path, ms = 210_000) {
    const stop = Date.now() + ms;
    while (Date.now() < stop) {
      const record = await json(path);
      if (!["queued", "running"].includes(record.status)) return record;
      await delay(300);
    }
    const latest = await json(path);
    if (!["queued", "running"].includes(latest.status)) return latest;
    assert.fail("Timed out: " + path + " · last status: " + latest.status);
  }
  async function sample(key) {
    const uploads = await json("/samples/" + key, {});
    const files = await Promise.all(uploads.map(file => wait("/uploads/" + file.id)));
    for (const file of files) assert.equal(file.status, "complete", file.error);
    return files;
  }
  const upload = (data, name) => fetchApi("/uploads", { method: "POST", headers: { "Content-Type": "application/octet-stream", "X-Filename": encodeURIComponent(name) }, body: data });
  const job = (inputs, goal, steps) => json("/jobs", { uploadIds: inputs.map(item => item.id), goal, steps });
  return { fetchApi, json, wait, sample, upload, job, sessionId: cookie.split("=")[1] };
}

test("image metadata, orientation, conversion, and session isolation", { skip: !base }, async () => {
  const client = await guest();
  const files = await client.sample("email");
  assert.ok(files[0].analysis.metadata.includes("GPS location"));
  assert.equal(files[0].analysis.pages[0].orientation, "Landscape");
  const first = await client.job([files[0]], "custom", [{ id: "metadata" }, { id: "convert", format: "png" }]);
  const result = await client.wait("/jobs/" + first.id);
  assert.equal(result.status, "complete", result.error);
  assert.equal(result.report.passed, true, JSON.stringify(result.report.checks));
  assert.equal(result.report.analysis.format, "png");
  assert.deepEqual(result.report.analysis.metadata, []);
  const report = await client.fetchApi("/jobs/" + first.id + "/report.json").then(res => res.json());
  assert.equal(report.operations.length, 2);
  assert.equal(report.events.findLast(event => event.stage === "verify").exitCode, 0);
  assert.ok(!("text" in report));
  const outside = await guest();
  assert.equal((await outside.fetchApi("/jobs/" + first.id)).status, 404);
  assert.equal((await client.fetchApi("/jobs/" + first.id + "/download")).status, 200);
});

test("rotates and resizes a photo and converts images and PDF pages both ways", { skip: !base }, async () => {
  const client = await guest();
  const [photo] = await client.sample("photo");
  const editedJob = await client.job([photo], "resize", [{ id: "rotate", degrees: 90 }, { id: "resize", maxEdge: 512 }]);
  const edited = await client.wait("/jobs/" + editedJob.id);
  assert.ok(edited.report?.passed, JSON.stringify(edited.report?.checks) ?? edited.error);
  assert.equal(edited.report.analysis.format, "jpeg");
  assert.equal(edited.report.analysis.pages[0].height, 512);
  assert.equal(edited.report.analysis.pages[0].orientation, "Portrait");

  const pdfJob = await client.job([photo], "convert", [{ id: "convert", format: "pdf" }]);
  const pdf = await client.wait("/jobs/" + pdfJob.id);
  assert.ok(pdf.report?.passed, JSON.stringify(pdf.report?.checks) ?? pdf.error);
  assert.equal(pdf.report.analysis.format, "pdf");
  assert.equal(pdf.report.analysis.pageCount, 1);

  const [scan] = await client.sample("cleanup");
  const exportJob = await client.job([scan], "convert", [{ id: "convert", format: "png", page: 1, dpi: 96 }]);
  const exported = await client.wait("/jobs/" + exportJob.id);
  assert.ok(exported.report?.passed, JSON.stringify(exported.report?.checks) ?? exported.error);
  assert.equal(exported.report.analysis.format, "png");
  assert.equal(exported.report.analysis.pageCount, 1);
  assert.deepEqual([exported.report.analysis.pages[0].width, exported.report.analysis.pages[0].height], [1056, 816]);
});

test("combines images in the approved order and measures a size candidate", { skip: !base }, async () => {
  const client = await guest();
  const files = await client.sample("email");
  const ordered = [files[2], files[0], files[1]];
  const job = await client.job(ordered, "combine", [{ id: "combine" }, { id: "compress", limit: 1_000_000, quality: "balanced" }]);
  const result = await client.wait("/jobs/" + job.id);
  assert.equal(result.status, "complete", result.error);
  assert.equal(result.report.passed, true, JSON.stringify(result.report.checks));
  assert.equal(result.report.analysis.pageCount, 3);
  assert.deepEqual(result.uploadIds, ordered.map(file => file.id));
  assert.equal((await client.fetchApi("/jobs/" + result.id + "/pages/0")).status, 200);
});

test("approves rotation and deskew, removes duplicate and blank pages", { skip: !base }, async () => {
  const client = await guest();
  const [file] = await client.sample("cleanup");
  assert.equal(file.analysis.pages[1].rotation, 90);
  assert.equal(file.analysis.pages[2].duplicateOf, 0);
  assert.equal(file.analysis.pages[3].blank, true);
  const fixes = [{ page: 0, rotate: 90, deskew: -4, remove: false }, { page: 1, rotate: 270, deskew: 0, remove: false },
    { page: 2, rotate: 0, deskew: 0, remove: true }, { page: 3, rotate: 0, deskew: 0, remove: true }];
  const job = await client.job([file], "cleanup", [{ id: "cleanup", fixes }]);
  const result = await client.wait("/jobs/" + job.id);
  assert.equal(result.status, "complete", result.error);
  assert.equal(result.report.passed, true, JSON.stringify(result.report.checks));
  assert.equal(result.report.analysis.pageCount, 2);
  assert.equal(result.report.analysis.pages[0].orientation, "Landscape");
  assert.equal(result.report.analysis.pages[1].orientation, "Portrait");
});

test("burns in selected redactions and strips extractable text and metadata", { skip: !base }, async () => {
  const client = await guest();
  const [file] = await client.sample("privacy");
  assert.equal(file.analysis.searchable, true);
  assert.ok(file.analysis.regions.length >= 5, JSON.stringify(file.analysis.regions));
  const hiddenOnlyJob = await client.job([file], "privacy", [{ id: "metadata" }]);
  const hiddenOnly = await client.wait("/jobs/" + hiddenOnlyJob.id);
  assert.ok(hiddenOnly.report?.passed, JSON.stringify(hiddenOnly.report?.checks) ?? hiddenOnly.error);
  assert.equal(hiddenOnly.report.analysis.searchable, true);
  assert.deepEqual(hiddenOnly.report.analysis.metadata, []);
  assert.ok(hiddenOnly.report.warnings.some(warning => warning.includes("Only hidden metadata was cleared")));

  const regions = file.analysis.regions.map(({ id }) => ({ id }));
  const job = await client.job([file], "privacy", [{ id: "redact", regions }, { id: "metadata" }]);
  const result = await client.wait("/jobs/" + job.id);
  assert.equal(result.status, "complete", result.error);
  assert.equal(result.report.passed, true, JSON.stringify(result.report.checks));
  assert.equal(result.report.text, "");
  assert.deepEqual(result.report.analysis.metadata, []);
  assert.ok(!JSON.stringify(result.report).includes("Morgan Vale"));
});

test("an impossible target produces Needs review even though commands succeeded", { skip: !base }, async () => {
  const client = await guest();
  const [file] = await client.sample("impossible");
  const job = await client.job([file], "limit", [{ id: "compress", limit: 1000, quality: "balanced" }]);
  const result = await client.wait("/jobs/" + job.id);
  assert.equal(result.status, "complete", result.error);
  assert.equal(result.report.passed, false);
  assert.equal(result.report.checks.find(check => check.label === "Upload size limit").passed, false);
  assert.equal(result.events.findLast(event => event.stage === "verify").exitCode, 0);
  assert.equal((await client.fetchApi("/jobs/" + job.id + "/download")).status, 200);
});

test("a simultaneous batch ZIP includes only verified outputs and failures", { skip: !base }, async () => {
  const client = await guest();
  const files = await client.sample("batch");
  assert.equal(files.length, 10);
  const jobs = await Promise.all(files.map((file, i) => client.job([file], i === 0 ? "limit" : "batch",
    i === 0 ? [{ id: "compress", limit: 1000, quality: "lossless" }] : [{ id: "metadata" }])));
  const results = await Promise.all(jobs.map(job => client.wait("/jobs/" + job.id)));
  assert.equal(results.filter(job => job.report?.passed).length, 9);
  const response = await client.fetchApi("/bundle", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jobs: jobs.map(job => job.id) }),
  });
  assert.ok(response.ok);
  const entries = unzipSync(new Uint8Array(await response.arrayBuffer()));
  assert.equal(Object.keys(entries).filter(name => name.startsWith("results/")).length, 9);
  assert.equal(JSON.parse(Buffer.from(entries["failures.json"]).toString()).failures.length, 1);
});

test("rejects oversized, corrupt and unapproved inputs and supports cancellation", { skip: !base }, async () => {
  const client = await guest();
  const invalid = await client.upload(Buffer.from("not a PDF"), "bad.pdf");
  assert.equal(invalid.status, 400);
  const broken = await client.upload(Buffer.from("%PDF-1.7\ncorrupt"), "corrupt.pdf");
  assert.equal((await client.wait("/uploads/" + (await broken.json()).id)).status, "failed");
  const locked = await client.upload(await readFile("tests/fixtures/encrypted.pdf"), "encrypted.pdf");
  const inspectedLocked = await client.wait("/uploads/" + (await locked.json()).id);
  assert.equal(inspectedLocked.status, "failed");
  assert.match(inspectedLocked.error, /encrypted/);
  const oversized = await client.upload(Buffer.alloc(30_000_001), "extra.jpg");
  assert.equal(oversized.status, 413);
  const jpeg = await readFile("samples/archive-card-1.jpg");
  const extra = Buffer.alloc(65_537, 0x20);
  extra.set([0xff, 0xef, 0xff, 0xff]); // JPEG APP15 with a valid segment length.
  const nearLimit = Buffer.concat([jpeg.subarray(0, 2), ...Array.from({ length: 456 }, () => extra), jpeg.subarray(2)]);
  assert.ok(nearLimit.length > 29_900_000 && nearLimit.length <= 30_000_000);
  const large = await client.upload(nearLimit, "large.jpg");
  assert.equal(large.status, 202);
  const inspectedLarge = await client.wait("/uploads/" + (await large.json()).id);
  assert.equal(inspectedLarge.status, "complete", inspectedLarge.error);
  const [source] = await client.sample("cleanup");
  const rejected = await client.fetchApi("/jobs", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ goal: "custom", uploadIds: [source.id], steps: [{ id: "__proto__" }] }),
  });
  assert.equal(rejected.status, 400);
  const job = await client.job([source], "limit", [{ id: "compress", limit: 1000, quality: "compact" }]);
  const canceled = await client.json("/jobs/" + job.id + "/cancel", {});
  assert.equal(canceled.status, "canceled");
  assert.equal((await client.fetchApi("/uploads/" + source.id + "/download")).status, 200);
});

test("OCR and 2 MB delivery verify actual searchability and dimensions", { skip: !base || !canOcr }, async () => {
  const client = await guest();
  const [file] = await client.sample("application");
  assert.equal(file.analysis.searchable, false);
  const job = await client.job([file], "limit", [{ id: "ocr" }, { id: "compress", limit: 2_000_000, quality: "balanced" }]);
  const result = await client.wait("/jobs/" + job.id);
  assert.equal(result.status, "complete", result.error);
  assert.equal(result.report.passed, true, JSON.stringify(result.report.checks));
  assert.ok(result.report.analysis.bytes <= 2_000_000);
  assert.match(result.report.text, /harbor/i);
});

test("worker timeout and scratch cleanup on a disposable local coordinator", { skip: !process.env.CLINIC_TEST_TIMEOUT_URL }, async () => {
  const client = await guest(process.env.CLINIC_TEST_TIMEOUT_URL);
  const [file] = await client.json("/samples/cleanup", {});
  const result = await client.wait("/uploads/" + file.id);
  assert.equal(result.status, "failed");
  assert.match(result.error, /time limit/);
  const root = process.env.CLINIC_TEST_TIMEOUT_DATA;
  if (root) {
    const files = await readdir(join(root, client.sessionId, file.id));
    assert.deepEqual(files.sort(), ["original", "record.json"]);
  }
});

test("Docker removes a worker and its stage files when it times out", { skip: !process.env.CLINIC_TEST_DOCKER }, async () => {
  const root = resolve(".clinic-data");
  await mkdir(root, { recursive: true });
  const folder = await mkdtemp(join(root, "timeout-test-"));
  try {
    await exec(process.execPath, ["--input-type=module", "-e", [
      'import assert from "node:assert/strict";',
      'import { runStage } from "./server/runner.mjs";',
      'const signal = new AbortController().signal;',
      'await assert.rejects(runStage({ recordDir: process.argv[1], verb: "inspect", kind: "pdf", files: ["samples/workshop-scans.pdf"], formats: ["pdf"], signal, accept: () => assert.fail("timed out worker returned output") }), /time limit/);',
    ].join(" "), folder], {
      env: { ...process.env, CLINIC_RUNNER: "docker", CLINIC_DATA_DIR: root, CLINIC_HOST_DATA_DIR: root, CLINIC_WORKER_TIMEOUT_MS: "100" },
    });
    assert.deepEqual(await readdir(folder), []);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("no labeled Docker containers remain after integration jobs", { skip: !process.env.CLINIC_TEST_DOCKER }, async () => {
  let stdout;
  for (let attempts = 0; attempts < 20; attempts++) {
    ({ stdout } = await exec("docker", ["ps", "-aq", "--filter", "label=dev.fileclinic.worker=1"]));
    if (!stdout.trim()) break;
    await delay(300);
  }
  assert.equal(stdout.trim(), "");
});
