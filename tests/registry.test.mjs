import test from "node:test";
import assert from "node:assert/strict";
import { filename, sniff, validatePlan } from "../server/validation.mjs";
import { suggestGoal } from "../lib/registry.mjs";

function file(format, pages = [{ width: 612, height: 792, searchable: false }]) {
  return { format, status: "complete", analysis: { pages, pageCount: pages.length, searchable: pages.some(page => page.searchable), regions: [] } };
}

test("reads supported real signatures and rejects mislabeled data", () => {
  assert.equal(sniff(Buffer.from("%PDF-1.7")), "pdf");
  assert.equal(sniff(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), "png");
  assert.equal(sniff(Buffer.from([255, 216, 255, 0])), "jpeg");
  assert.equal(sniff(Buffer.from("RIFF1234WEBP")), "webp");
  assert.throws(() => sniff(Buffer.from("some text.pdf")), /signature/);
  assert.throws(() => sniff(Buffer.from("RIFF0")), /signature/);
});

test("filenames retain their display characters without paths or control bytes", () => {
  assert.equal(filename(encodeURIComponent("../nested\\summer résumé.pdf\n")), "summer résumé.pdf");
  assert.equal(filename("%e0"), "Untitled");
  assert.equal(filename("%2e%2e"), "Untitled");
});

test("plain language selects a fixed goal and translates a KB limit", () => {
  assert.deepEqual(suggestGoal("I need one PDF under 820 KB for these scans"), { goal: "combine", limit: .82, searchable: true });
  assert.deepEqual(suggestGoal("Remove private information before I share this."), { goal: "privacy" });
  assert.equal(suggestGoal("do something clever"), null);
});

test("rejects unknown and polluted operation IDs, extra steps, invalid sizes and invalid ordering", () => {
  assert.throws(() => validatePlan("custom", [{ id: "constructor" }], [file("pdf")]), /unknown/);
  assert.throws(() => validatePlan("custom", [{ id: "run arbitrary" }], [file("pdf")]), /unknown/);
  assert.throws(() => validatePlan("custom", [{ id: "metadata" }, { id: "metadata" }], [file("pdf")]), /repeated/);
  assert.throws(() => validatePlan("limit", [{ id: "compress", limit: 99, quality: "lossless" }], [file("pdf")]), /size limit/);
  assert.throws(() => validatePlan("custom", [{ id: "compress", limit: 1234, quality: "lossless" }, { id: "metadata" }], [file("pdf")]), /last/);
  assert.throws(() => validatePlan("custom", [{ id: "metadata" }], [file("pdf"), file("pdf")]), /Combine/);
});

test("validates page changes against the original page positions", () => {
  const plan = validatePlan("cleanup", [{ id: "cleanup", fixes: [{ page: 0, rotate: 90, remove: false, deskew: 4 }, { page: 1, rotate: 0, remove: true, deskew: 0 }] }], [file("pdf", [{ width: 612, height: 792 }, { width: 612, height: 792 }])]);
  assert.equal(plan.pageCount, 1);
  assert.equal(plan.expectedPages[0].height, 612);
  assert.equal(plan.expectedPages[0].width, 792);
  assert.throws(() => validatePlan("cleanup", [{ id: "cleanup", fixes: [{ page: 0, rotate: 0, remove: true, deskew: 0 }] }], [file("pdf")]), /at least one page/);
});

test("only trusts exact server-detected regions or bounded manual regions", () => {
  const source = file("pdf");
  const approved = { id: "a", page: 0, box: [.1, .1, .2, .2], text: "Sample", label: "Identifier" };
  source.analysis.regions.push(approved);
  const plan = validatePlan("privacy", [{ id: "redact", regions: [{ id: "a", page: 50, box: [0, 0, 2, 2] }] }], [source]);
  assert.deepEqual(plan.steps[0].regions, [approved]);
  assert.throws(() => validatePlan("privacy", [{ id: "redact", regions: [{ id: "manual-two", page: 0, box: [.3, .3, .25, 1] }] }], [source]), /invalid/);
});

test("converts raw image pixel dimensions to output points only when writing a PDF", () => {
  const source = file("jpeg", [{ width: 1050, height: 780 }]);
  const image = validatePlan("custom", [{ id: "convert", format: "webp", command: "unsafe-extra-field" }], [source]);
  assert.deepEqual(image.steps, [{ id: "convert", format: "webp" }]);
  assert.equal(image.expectedPages[0].width, 1050);
  const pdf = validatePlan("search", [{ id: "ocr" }], [source]);
  assert.equal(pdf.format, "pdf");
  assert.equal(pdf.expectedPages[0].width, 612);
  assert.equal(pdf.expectText, true);
});

test("a reusable rotation can follow OCR and precede final measured compression", () => {
  const plan = validatePlan("batch", [
    { id: "ocr" },
    { id: "rotate", degrees: 90 },
    { id: "compress", limit: 2_000_000, quality: "balanced" },
  ], [file("jpeg", [{ width: 1050, height: 780 }])]);
  assert.equal(plan.expectedPages[0].height, 612);
  assert.ok(plan.expectedPages[0].width < 612);
  const image = validatePlan("batch", [{ id: "rotate", degrees: 90 }], [file("jpeg")]);
  assert.equal(image.format, "jpeg");
  assert.equal(image.expectedPages[0].width, 792);
});

test("PDF page export validates selection and resets the output to one image", () => {
  const source = file("pdf", [{ width: 612, height: 792 }, { width: 792, height: 612, searchable: true }]);
  const plan = validatePlan("convert", [{ id: "convert", format: "png", page: 1, dpi: 96 }], [source]);
  assert.equal(plan.pageCount, 1);
  assert.equal(plan.expectText, false);
  assert.deepEqual(plan.expectedPages[0], { width: 1056, height: 816, isImage: true });
  assert.throws(() => validatePlan("convert", [{ id: "convert", format: "png", page: 2, dpi: 96 }], [source]), /page and an image resolution/);
});

test("photo resize calculates proportional dimensions and PDF input gets an explanation", () => {
  const source = file("jpeg", [{ width: 1000, height: 500 }]);
  assert.deepEqual(validatePlan("resize", [{ id: "resize", maxEdge: 320 }], [source]).expectedPages[0],
    { width: 320, height: 160, isImage: true });
  assert.throws(() => validatePlan("resize", [{ id: "resize", maxEdge: 320 }], [file("pdf")]), /Export a PDF page as an image first/);
});
