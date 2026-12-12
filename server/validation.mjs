import { Problem } from "../lib/plan.mjs";
export { Problem, validatePlan } from "../lib/plan.mjs";

export const isId = (value) => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
export function sniff(buffer) {
  if (buffer.subarray(0, 5).toString() === "%PDF-") return "pdf";
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png";
  if (buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return "jpeg";
  if (buffer.subarray(0, 4).toString() === "RIFF" && buffer.subarray(8, 12).toString() === "WEBP") return "webp";
  throw new Problem("This file does not have a supported PDF, PNG, JPG, or WebP signature.");
}
export function filename(value) {
  let decoded;
  try { decoded = decodeURIComponent(value ?? ""); } catch { decoded = ""; }
  const base = decoded.split(/[\\/]/).at(-1).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  return (base === "." || base === ".." ? "" : [...base].slice(0, 120).join("")) || "Untitled";
}
