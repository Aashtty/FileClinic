import type { Job, Upload } from "./types";

let session: Promise<{ isolated: boolean; directUploads?: boolean }> | undefined;
async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch("/api" + path, { cache: "no-store", ...options });
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    throw new Error(details.error ?? "FileClinic’s processor could not respond. Check that the API is running and try again.");
  }
  return response.json();
}
export function ensureSession() {
  return session ??= request<{ isolated: boolean; directUploads?: boolean }>("/session").catch(error => { session = undefined; throw error; });
}
export async function uploadFile(file: File) {
  const mode = await ensureSession();
  if (mode.directUploads) {
    const { uploadPresigned } = await import("@vercel/blob/client");
    const target = await json<{ id: string; path: string }>("/uploads/init", { name: file.name, size: file.size });
    await uploadPresigned(target.path, file, {
      access: "private", handleUploadUrl: "/api/uploads/token", clientPayload: target.id,
      contentType: "application/octet-stream", multipart: file.size > 5_000_000,
    });
    return json<Upload>("/uploads/" + target.id + "/complete", {});
  }
  return request<Upload>("/uploads", {
    method: "POST", headers: { "Content-Type": "application/octet-stream", "X-Filename": encodeURIComponent(file.name) },
    body: file,
  });
}
export async function json<T>(path: string, payload?: unknown, method = "POST") {
  await ensureSession();
  return request<T>(path, { method, headers: { "Content-Type": "application/json" }, body: payload === undefined ? undefined : JSON.stringify(payload) });
}
export async function get<T>(path: string) {
  await ensureSession();
  return request<T>(path);
}
export const pageSource = (record: Upload | Job, page: number) =>
  "/api/" + ("uploadIds" in record ? "jobs/" : "uploads/") + record.id + "/pages/" + page;
export const pending = (status: string) => status === "queued" || status === "running";
export function size(bytes?: number, precise = false) {
  if (bytes === undefined) return "—";
  if (bytes < 1000) return bytes + " B";
  if (bytes < 1_000_000) return (bytes / 1000).toFixed(precise ? 1 : 0) + " KB";
  return (bytes / 1_000_000).toFixed(2) + " MB";
}
