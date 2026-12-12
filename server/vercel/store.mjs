import { BlobPreconditionFailedError, del, get, getDownloadUrl, head, issueSignedToken, list, presignUrl, put } from "@vercel/blob";
import { isId, Problem } from "../validation.mjs";

export const TTL = 86_400_000;
const prefix = "fileclinic-v1";
const options = { access: "private", addRandomSuffix: false, ttlDays: 1, cacheControlMaxAge: 60 };

export function blobPath(session, id, leaf = "") {
  if (!isId(session) || !isId(id)) throw new Problem("File or job not found.", 404);
  return prefix + "/" + session + "/" + id + "/" + leaf;
}

const metadataPath = (session, id) => blobPath(session, id, "record.json");

export async function loadRecord(session, id, kind) {
  const reply = await get(metadataPath(session, id), { access: "private", useCache: false });
  if (!reply || reply.statusCode !== 200) throw new Problem("File or job not found or expired.", 404);
  const value = await new Response(reply.stream).json();
  if (value.expiresAt < Date.now() || (kind && kind !== value.kind)) throw new Problem("File or job not found or expired.", 404);
  return { value, etag: reply.blob.etag };
}

export async function saveRecord(session, value, etag) {
  const result = await put(metadataPath(session, value.id), JSON.stringify(value), {
    ...options, contentType: "application/json", ...(etag ? { ifMatch: etag } : {}),
  });
  return { value, etag: result.etag };
}

export function isConflict(error) {
  return error instanceof BlobPreconditionFailedError;
}

export async function removeRecord(session, id) {
  const folder = blobPath(session, id);
  let cursor;
  do {
    const result = await list({ cursor, prefix: folder });
    if (result.blobs.length) await del(result.blobs.map(blob => blob.pathname));
    cursor = result.hasMore ? result.cursor : undefined;
  } while (cursor);
}

export async function listJobs(session) {
  if (!isId(session)) return [];
  const folder = prefix + "/" + session + "/";
  let cursor;
  const jobs = [];
  do {
    const result = await list({ prefix: folder, limit: 100, cursor });
    for (const blob of result.blobs) {
      if (!blob.pathname.endsWith("/record.json")) continue;
      const id = blob.pathname.slice(folder.length).split("/")[0];
      const current = await loadRecord(session, id).catch(error => {
        if (error.status !== 404) throw error;
        return null;
      });
      if (current?.value.kind === "job") jobs.push(current.value);
    }
    cursor = result.hasMore ? result.cursor : undefined;
  } while (cursor);
  return jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export const putArtifact = (path, body, contentType, extra = {}) => put(path, body, { ...options, contentType, ...extra });
export const getArtifact = path => get(path, { access: "private", useCache: false });
export const headArtifact = path => head(path);
export const deleteArtifacts = paths => paths.length ? del(paths) : Promise.resolve();

export async function signedArtifact(path, attachment = false) {
  const validUntil = Date.now() + 60_000;
  const token = await issueSignedToken({ pathname: path, operations: ["get"], validUntil });
  const { presignedUrl } = await presignUrl(token, { operation: "get", pathname: path, access: "private", validUntil, useCache: false });
  return attachment ? getDownloadUrl(presignedUrl) : presignedUrl;
}
