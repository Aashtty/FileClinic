export const MAX_BYTES = 30_000_000;
export const MAX_PAGES = 40;
export const MAX_FILES = 10;
export const FORMATS = ["pdf", "png", "jpeg", "webp"];
export const IMAGE_FORMATS = ["png", "jpeg", "webp"];

export const operations = {
  combine: { title: "Combine into one PDF", description: "Put the files in your chosen order and normalize image orientation.", risk: "Lossless image embedding" },
  cleanup: { title: "Apply page fixes", description: "Rotate or straighten pages and remove pages you approve.", risk: "Review page changes" },
  rotate: { title: "Rotate clockwise", description: "Turn an image or all PDF pages by the chosen angle.", risk: "JPG pixels are re-encoded" },
  ocr: { title: "Add searchable text", description: "Recognize printed text on scanned pages and preserve existing text.", risk: "OCR accuracy varies" },
  compress: { title: "Fit the size limit", description: "Try lossless compression, then use your approved quality floor if needed.", risk: "May reduce image quality" },
  redact: { title: "Burn in selected redactions", description: "Cover approved regions and rebuild the file from its visible pixels.", risk: "PDF text and interactivity are removed" },
  metadata: { title: "Remove embedded metadata", description: "Remove embedded location, camera and document details.", risk: "Metadata removed" },
  convert: { title: "Change file format", description: "Convert an image or export one PDF page as an image.", risk: "JPG and WebP can lose fine detail" },
  resize: { title: "Resize image", description: "Set the longest side in pixels and keep the original proportions.", risk: "Smaller images retain less detail" },
};

export const samples = [
  { key: "application", name: "Application scan", description: "A raster form to make searchable under 2 MB.", goal: "limit", limit: 2, files: ["harbor-application-scan.pdf"] },
  { key: "privacy", name: "Safe sharing", description: "A fictional service form with personal details.", goal: "privacy", files: ["field-service-form.pdf"] },
  { key: "cleanup", name: "Messy scan", description: "A crooked page, a sideways page, a duplicate and a blank.", goal: "cleanup", files: ["workshop-scans.pdf"] },
  { key: "email", name: "Email attachment", description: "Three field notes to put in order as one PDF.", goal: "combine", limit: 1, files: ["river-notes-01.jpg", "river-notes-02.png", "river-notes-03.webp"] },
  { key: "batch", name: "Batch recipe", description: "Ten fictional field cards for a single recipe.", goal: "batch", files: Array.from({ length: 10 }, (_, i) => "archive-card-" + (i + 1) + ".jpg") },
  { key: "photo", name: "Photo for a web form", description: "Try resizing a JPG or converting it to PNG, WebP, or PDF.", goal: "resize", maxEdge: 640, files: ["river-notes-01.jpg"] },
  { key: "impossible", name: "Impossible size target", description: "A dense, legible reference with a deliberately tiny limit.", goal: "limit", limit: 0.001, files: ["dense-reference.pdf"] },
];

export function suggestGoal(raw) {
  const query = raw.trim().toLowerCase();
  const measured = query.match(/(\d+(?:\.\d+)?)\s*(kb|mb)\b/);
  const limit = measured ? Number(measured[1]) / (measured[2] === "kb" ? 1000 : 1) : undefined;
  const searchable = /\b(ocr|searchable|search|scans?|scanned|selectable)\b/.test(query);
  if (/\b(private|privacy|personal|redact|sensitive|metadata|gps|confidential)\b/.test(query)) return { goal: "privacy" };
  const imageType = query.match(/(?:to|as|into)\s+(png|jpe?g|webp|pdf)\b/)?.[1];
  const edge = query.match(/(\d+)\s*(?:px|pixels)\b/);
  if (imageType || /\b(convert|export)\b/.test(query)) return { goal: "convert", format: imageType === "jpg" ? "jpeg" : imageType, limit };
  if (edge || /\bresize\b/.test(query)) return { goal: "resize", maxEdge: edge ? Number(edge[1]) : undefined, limit };
  if (/\b(combine|merge|one pdf|single pdf|email|e-mail|attachment|together)\b/.test(query)) return { goal: "combine", limit, searchable };
  if (/\b(crooked|deskew|sideways|rotate|blank|duplicates?|clean|straighten)\b/.test(query)) return { goal: "cleanup" };
  if (measured || /\b(size|upload|compress|smaller|limit)\b/.test(query)) return { goal: "limit", limit, searchable };
  if (searchable) return { goal: "search", searchable: true };
  return null;
}
