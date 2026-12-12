export type Format = "pdf" | "png" | "jpeg" | "webp";
export type Goal = "search" | "limit" | "privacy" | "cleanup" | "combine" | "convert" | "resize" | "custom" | "batch";
export type Operation = "combine" | "cleanup" | "rotate" | "ocr" | "compress" | "redact" | "metadata" | "convert" | "resize";
export type Status = "queued" | "running" | "complete" | "failed" | "canceled";
export type Region = { id: string; page: number; box: [number, number, number, number]; label: string; text?: string };
export type Fix = { page: number; rotate: number; deskew: number; remove: boolean };
export type Profile = "lossless" | "balanced" | "compact";
export type Step = {
  id: Operation; quality?: Profile; limit?: number; regions?: Region[]; fixes?: Fix[];
  format?: Format; degrees?: number; page?: number; dpi?: number; maxEdge?: number;
};
export type PageInfo = {
  width: number; height: number; orientation: string; rotation?: number; suggestedRotation?: number;
  suggestedDeskew?: number; blank?: boolean; duplicateOf?: number; dpi?: number; searchable: boolean;
};
export type Analysis = {
  format: Format; signature: string; bytes: number; pageCount: number; pages: PageInfo[];
  searchable: boolean; textPages: number; metadata: string[]; regions: Region[];
  warnings: string[]; tools: Record<string, string>;
};
export type Upload = {
  id: string; name: string; bytes: number; format: Format; status: Status; error?: string;
  createdAt: string; analysis?: Analysis;
};
export type JobEvent = { stage: string; state: "running" | "done" | "failed"; time: string; exitCode?: number };
export type Report = {
  passed: boolean; checks: { label: string; passed: boolean; detail: string }[];
  analysis: Analysis; quality: string; measurements: { label: string; bytes: number }[];
  warnings: string[]; text: string; operations: { id: Operation; settings: Record<string, unknown>; tools: Record<string, string> }[];
};
export type Job = {
  id: string; name: string; uploadIds: string[]; goal: Goal; steps: Step[]; status: Status;
  events: JobEvent[]; createdAt: string; report?: Report; error?: string; outputName?: string;
};
export type Recipe = { name: string; steps: Step[]; limit: number };
