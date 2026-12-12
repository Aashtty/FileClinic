import { MAX_BYTES, MAX_FILES, MAX_PAGES, FORMATS, IMAGE_FORMATS, operations } from "./registry.mjs";

export class Problem extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const between = (value, min, max) => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
const validPage = (value, count) => Number.isInteger(value) && between(value, 0, count - 1);
const bad = (message) => { throw new Problem(message); };

export function validatePlan(goal, requested, uploads) {
  if (!["search", "limit", "privacy", "cleanup", "combine", "convert", "resize", "custom", "batch"].includes(goal)) bad("Choose a supported file goal.");
  if (!uploads.length || uploads.length > MAX_FILES || uploads.some(file => file.status !== "complete")) bad("Choose up to ten fully inspected files.");
  if (!Array.isArray(requested) || !requested.length || requested.length > Object.keys(operations).length) bad("Choose at least one approved operation.");
  const pages = uploads.reduce((sum, file) => sum + file.analysis.pageCount, 0);
  if (pages > MAX_PAGES) bad("A single result may have at most 40 pages. Use Batch to prepare files individually.");
  let format = uploads[0].format;
  let pageCount = pages;
  let expectedPages = uploads.flatMap(file => file.analysis.pages.map(page => ({
    width: page.width, height: page.height, isImage: file.format !== "pdf",
  })));
  function normalizePdfSizes() {
    expectedPages = expectedPages.map(page => {
      if (!page.isImage) return page;
      const scale = Math.min(1, 612 / page.width, 14400 / page.height);
      return { width: page.width * scale, height: page.height * scale };
    });
  }
  let expectText = uploads.some(file => file.analysis.searchable);
  const seen = new Set();
  const canonical = requested.map((step, i) => {
    const id = step?.id;
    if (typeof id !== "string" || !Object.hasOwn(operations, id) || seen.has(id)) bad("The recipe contains an unknown or repeated operation.");
    if (seen.has("redact") && !["metadata", "compress"].includes(id)) bad("After covering visible details, you can clear metadata or compress the file. Export a copy first if you need to change its geometry.");
    seen.add(id);
    if (i === 0 && uploads.length > 1 && id !== "combine") bad("Combine the uploaded files before applying other operations.");
    if (id === "combine") {
      if (uploads.length < 2) bad("Add at least two files to make one PDF.");
      if (i !== 0) bad("Combine files before applying other steps.");
      format = "pdf";
      normalizePdfSizes();
    }
    if (id === "ocr") {
      if (format !== "pdf" && !IMAGE_FORMATS.includes(format)) bad("OCR needs a PDF or a static image.");
      format = "pdf";
      normalizePdfSizes();
      expectText = true;
    }
    if (id === "rotate") {
      if (![90, 180, 270].includes(step.degrees)) bad("Choose a clockwise rotation of 90°, 180°, or 270°.");
      if (step.degrees !== 180) expectedPages = expectedPages.map(page => ({ ...page, width: page.height, height: page.width }));
      return { id, degrees: step.degrees };
    }
    if (id === "convert") {
      if (!FORMATS.includes(step.format) || format === step.format) bad("Choose a different output format.");
      if (format === "pdf") {
        if (!validPage(step.page, pageCount) || ![96, 150, 300].includes(step.dpi)) bad("Choose a PDF page and an image resolution.");
        const source = expectedPages[step.page];
        const scale = Math.min(step.dpi / 72, 4000 / Math.max(source.width, source.height));
        expectedPages = [{ width: Math.ceil(source.width * scale), height: Math.ceil(source.height * scale), isImage: true }];
        pageCount = 1;
        expectText = false;
        format = step.format;
        return { id, format, page: step.page, dpi: step.dpi };
      }
      format = step.format;
      if (format === "pdf") normalizePdfSizes();
      return { id, format };
    }
    if (id === "resize") {
      if (!IMAGE_FORMATS.includes(format)) bad("Resize works on images. Export a PDF page as an image first.");
      if (!Number.isInteger(step.maxEdge) || !between(step.maxEdge, 32, 8000)) bad("Enter a longest side from 32 to 8,000 pixels.");
      expectedPages = expectedPages.map(page => {
        const scale = Math.min(1, step.maxEdge / Math.max(page.width, page.height));
        return { ...page, width: Math.max(1, Math.round(page.width * scale)), height: Math.max(1, Math.round(page.height * scale)) };
      });
      return { id, maxEdge: step.maxEdge };
    }
    if (id === "cleanup") {
      if (i !== 0 || uploads.length !== 1 || format !== "pdf") bad("Page fixes must be first on a single PDF.");
      if (!Array.isArray(step.fixes) || !step.fixes.length || step.fixes.length > pageCount) bad("Approve at least one page fix.");
      const used = new Set();
      const fixes = step.fixes.map(fix => {
        if (!fix || !validPage(fix.page, pageCount) || used.has(fix.page) || ![0, 90, 180, 270].includes(fix.rotate) ||
            !between(fix.deskew, -8, 8) || typeof fix.remove !== "boolean") bad("A page fix is invalid.");
        used.add(fix.page);
        return { page: fix.page, rotate: fix.rotate, deskew: fix.deskew, remove: fix.remove };
      });
      expectedPages = expectedPages.flatMap((page, index) => {
        const fix = fixes.find(item => item.page === index);
        if (fix?.remove) return [];
        if (fix?.rotate === 90 || fix?.rotate === 270) return [{ ...page, width: page.height, height: page.width }];
        return [page];
      });
      pageCount = expectedPages.length;
      if (!pageCount) bad("Keep at least one page in the result.");
      expectText = uploads[0].analysis.pages.some((page, index) => page.searchable && !fixes.some(fix => fix.page === index && fix.remove));
      return { id, fixes };
    }
    if (id === "redact") {
      if (i !== 0 || uploads.length !== 1) bad("Use redaction as the first operation on a single file.");
      if (!Array.isArray(step.regions) || !step.regions.length || step.regions.length > 100) bad("Select at least one region to redact.");
      const used = new Set();
      const regions = step.regions.map(region => {
        if (!region || typeof region.id !== "string" || used.has(region.id)) bad("A redaction region is invalid.");
        used.add(region.id);
        const detected = uploads[0].analysis.regions.find(candidate => candidate.id === region.id);
        if (detected) return detected;
        if (!/^manual-[a-z0-9-]{1,48}$/.test(region.id) || !validPage(region.page, pageCount) ||
            !Array.isArray(region.box) || region.box.length !== 4 || region.box.some(n => !between(n, 0, 1)) ||
            region.box[2] - region.box[0] < .002 || region.box[3] - region.box[1] < .002) bad("A redaction region is invalid.");
        return { id: region.id, page: region.page, box: region.box, label: "Manual region" };
      });
      expectText = false;
      return { id, regions };
    }
    if (id === "compress") {
      if (i !== requested.length - 1) bad("Compression must be last so the result can be verified against your limit.");
      if (!Number.isInteger(step.limit) || !between(step.limit, 1000, MAX_BYTES) ||
          !["lossless", "balanced", "compact"].includes(step.quality)) bad("Use a size limit between 0.001 and 30 MB and choose a quality floor.");
      return { id, limit: step.limit, quality: step.quality };
    }
    return { id };
  });
  if (!FORMATS.includes(format)) bad("Unsupported output format.");
  if (goal === "search" && (format !== "pdf" || !expectText)) bad("Keep OCR to make the result searchable.");
  if (goal === "limit" && !seen.has("compress")) bad("Keep compression to verify an upload limit.");
  if (goal === "combine" && (!seen.has("combine") || format !== "pdf")) bad("Keep Combine to create a single PDF.");
  if (goal === "convert" && !seen.has("convert")) bad("Keep the format change in the plan.");
  if (goal === "resize" && !seen.has("resize")) bad("Keep the resize step in the plan.");
  if (goal === "cleanup" && !seen.has("cleanup") && !seen.has("rotate")) bad("Approve page changes to clean up the scan.");
  if (goal === "privacy" && (!seen.has("redact") && !seen.has("metadata"))) bad("Select regions or remove metadata to prepare a private copy.");
  return { steps: canonical, format, pageCount, expectText, expectedPages };
}
