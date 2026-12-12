"use client";

import { useEffect, useRef, useState } from "react";
import {
  Activity, ArrowDown, ArrowRight, ArrowUp, ArrowUpRight, BookOpen, Check, ChevronRight, CircleAlert, Clock3,
  FileCheck2, FileImage, Files, FileSearch, FileText, FlaskConical, FolderOpen, Grid2X2, History, Layers, LoaderCircle,
  LockKeyhole, Maximize2, Moon, PanelsTopLeft, Plus, ScanLine, Settings2, ShieldCheck, Sparkles, Sun, UploadCloud, X,
} from "lucide-react";
import { ensureSession, get, json, pending, size, uploadFile } from "../lib/client";
import { MAX_BYTES, MAX_FILES, operations, samples, suggestGoal } from "../lib/registry.mjs";
import { validatePlan } from "../lib/plan.mjs";
import type { Fix, Format, Goal, Job, Profile, Recipe, Region, Step, Upload } from "../lib/types";
import { RedactionEditor } from "./redaction-editor";
import { CleanupPreview, Health, Modal, PageFixes, PageNav, PlanChain, Preview, Processing, Result } from "./workflow";

const goals = [
  { id: "limit", title: "Make it smaller", detail: "Meet a website or email size limit.", tag: "PDF & images", icon: Maximize2, color: "blue" },
  { id: "search", title: "Make text searchable", detail: "Turn scans or photos into a PDF you can search.", tag: "Scan or photo → PDF", icon: FileSearch, color: "green" },
  { id: "privacy", title: "Remove private details", detail: "Cover names or clear hidden location data.", tag: "PDF & images", icon: ShieldCheck, color: "rose" },
  { id: "combine", title: "Make one PDF", detail: "Put photos and documents in order.", tag: "2–10 files → PDF", icon: Layers, color: "lavender" },
  { id: "cleanup", title: "Fix orientation", detail: "Turn a photo or straighten and arrange PDF pages.", tag: "PDF & images", icon: ScanLine, color: "amber" },
  { id: "convert", title: "Change file format", detail: "Convert a photo or save a PDF page as an image.", tag: "PDF, JPG, PNG & WebP", icon: FileImage, color: "blue" },
  { id: "resize", title: "Resize an image", detail: "Set the longest side in pixels.", tag: "JPG, PNG & WebP", icon: Maximize2, color: "blue" },
  { id: "custom", title: "Custom plan", detail: "Build and order your own steps.", tag: "PDF & images", icon: Settings2, color: "neutral" },
] as const;

const sampleIcons = { application: FileSearch, privacy: ShieldCheck, cleanup: ScanLine, email: Layers, batch: Grid2X2, photo: FileImage, impossible: CircleAlert };
const formatName = { pdf: "PDF", jpeg: "JPG", png: "PNG", webp: "WebP" };
const batchPresets: Record<string, Step[]> = {
  "Remove hidden details": [{ id: "metadata" }],
  "Make searchable PDFs": [{ id: "ocr" }],
  "Fit under a size limit": [{ id: "compress" }],
  "Resize photos": [{ id: "resize", maxEdge: 1600 }],
  "Convert to JPG": [{ id: "convert", format: "jpeg", page: 0, dpi: 150 }],
  "Rotate files": [{ id: "rotate", degrees: 90 }],
  "Cover private details": [{ id: "redact" }, { id: "metadata" }],
  "Review PDF pages": [{ id: "cleanup" }],
};
const statusLabel = { queued: "Queued", running: "Working", complete: "Ready", failed: "Failed", canceled: "Canceled" };
type Draft = { fixes: Fix[]; regions: Region[]; selected: string[] };
const emptyDraft: Draft = { fixes: [], regions: [], selected: [] };
const initialBatch: Step[] = [{ id: "metadata" }];
type View = "workspace" | "batch" | "history";
type LocalRecipe = Recipe & { id: string };

function buildSteps(goal: Goal, format?: Format, addSearch = false, addLimit = false): Step[] {
  if (goal === "privacy") return [{ id: "redact" }, { id: "metadata" }];
  if (goal === "cleanup") return [format && format !== "pdf" ? { id: "rotate", degrees: 90 } : { id: "cleanup" }];
  if (goal === "convert") return [{ id: "convert", format: format === "png" ? "jpeg" : "png", page: 0, dpi: 150 }];
  if (goal === "resize") return [{ id: "resize", maxEdge: 1600 }];
  return [
    ...(goal === "combine" ? [{ id: "combine" as const }] : []),
    ...(goal === "search" || addSearch ? [{ id: "ocr" as const }] : []),
    ...(goal === "limit" || addLimit ? [{ id: "compress" as const }] : []),
  ];
}

function checkPlan(purpose: Goal, list: Step[], files: Upload[]) {
  try { return { plan: validatePlan(purpose, list, files), message: "" }; }
  catch (error) { return { plan: null, message: (error as Error).message }; }
}

export function FileClinic() {
  const [isolated, setIsolated] = useState<boolean | null>(null);
  const [view, setView] = useState<View>("workspace");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [goal, setGoal] = useState<Goal | null>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [focusId, setFocusId] = useState("");
  const [page, setPage] = useState(0);
  const [prompt, setPrompt] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [limitUnit, setLimitUnit] = useState<"MB" | "KB">("MB");
  const [limit, setLimit] = useState("2");
  const [quality, setQuality] = useState<Profile>("balanced");
  const [steps, setSteps] = useState<Step[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [batchReview, setBatchReview] = useState(false);
  const [batchPreset, setBatchPreset] = useState("Remove hidden details");
  const [batchAdvanced, setBatchAdvanced] = useState(false);
  const [batchSkipped, setBatchSkipped] = useState<{ id: string; name: string; reason: string }[]>([]);
  const [sampleOpen, setSampleOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [alert, setAlert] = useState("");
  const [note, setNote] = useState("");
  const [job, setJob] = useState<Job | null>(null);
  const [history, setHistory] = useState<Job[]>([]);
  const [batchJobs, setBatchJobs] = useState<Job[]>([]);
  const [batchSteps, setBatchSteps] = useState<Step[]>(initialBatch);
  const [recipes, setRecipes] = useState<LocalRecipe[]>([]);
  const [recipeName, setRecipeName] = useState("");
  const [removeOpen, setRemoveOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const dragId = useRef("");
  const dropDepth = useRef(0);
  const activeUploads = uploads.filter(file => file.status === "complete");
  const active = uploads.find(file => file.id === focusId && file.analysis) ?? activeUploads[0];
  const goalInfo = goals.find(item => item.id === goal);
  const editingRedactions = steps.some(step => step.id === "redact");
  const editingFixes = steps.some(step => step.id === "cleanup");
  const { fixes, regions, selected } = active ? drafts[active.id] ?? emptyDraft : emptyDraft;
  const allRegions = [...(active?.analysis?.regions ?? []), ...regions];

  function editDraft(fileId: string, update: (value: Draft) => Draft) {
    setDrafts(current => ({ ...current, [fileId]: update(current[fileId] ?? emptyDraft) }));
  }

  function setFixes(next: Fix[]) {
    if (active) editDraft(active.id, draft => ({ ...draft, fixes: next }));
  }
  const analyzing = uploads.some(file => pending(file.status));
  const jobPending = !!job && pending(job.status);
  const batchRunning = batchJobs.some(item => pending(item.status));
  const openHistory = () => {
    setView("history"); setAlert("");
    get<Job[]>("/jobs").then(setHistory).catch(error => setAlert(error.message));
  };

  useEffect(() => {
    ensureSession().then(value => setIsolated(value.isolated)).catch(() => {});
    if (localStorage.getItem("fileclinic-theme") === "dark") {
      document.documentElement.dataset.theme = "dark";
      setTheme("dark");
    }
    try { setRecipes(JSON.parse(localStorage.getItem("fileclinic-recipes") ?? "[]")); } catch { /* start with an empty recipe library */ }
  }, []);

  useEffect(() => {
    let disposed = false;
    let polling = false;
    const timer = window.setInterval(async () => {
      if (polling) return;
      const uploadIds = uploads.filter(file => pending(file.status)).map(file => file.id);
      const jobIds = [...new Set([job, ...batchJobs].filter((item): item is Job => Boolean(item && pending(item.status))).map(item => item.id))];
      if (!uploadIds.length && !jobIds.length) return;
      polling = true;
      const updates = await Promise.allSettled([
        ...uploadIds.map(id => get<Upload>("/uploads/" + id)),
        ...jobIds.map(id => get<Job>("/jobs/" + id)),
      ]);
      polling = false;
      if (disposed) return;
      const ready = updates.flatMap(update => update.status === "fulfilled" ? [update.value] : []);
      if (!ready.length) return;
      if (uploadIds.length) setUploads(current => current.map(file => ready.find((item): item is Upload => item.id === file.id && !("uploadIds" in item)) ?? file));
      if (jobIds.length) {
        setJob(current => current ? ready.find((item): item is Job => item.id === current.id && "uploadIds" in item) ?? current : null);
        setBatchJobs(current => current.map(file => ready.find((item): item is Job => item.id === file.id && "uploadIds" in item) ?? file));
      }
    }, 1050);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [uploads, job, batchJobs]);

  function changeTheme() {
    const next = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("fileclinic-theme", next);
    setTheme(next);
  }

  function scrollToWork() {
    window.setTimeout(() => work.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" }), 90);
  }

  function selectGoal(next: Goal, addSearch = false, addLimit = false) {
    setGoal(next); setAlert(""); setNote(""); setJob(null); setAdvanced(next === "custom");
    setSteps(buildSteps(next, active?.format, addSearch, addLimit));
  }

  function suggest(request: string) {
    const proposal = suggestGoal(request);
    if (!proposal) { setNote("Try “resize this photo to 1200 pixels” or “make one PDF under 2 MB.”"); return; }
    if (proposal.limit !== undefined) { setLimit(String(proposal.limit)); setLimitUnit("MB"); }
    selectGoal(proposal.goal as Goal, proposal.searchable, proposal.limit !== undefined);
    if (proposal.format) setSteps([{ id: "convert", format: proposal.format as Format, page: 0, dpi: 150 }, ...(proposal.limit !== undefined ? [{ id: "compress" as const }] : [])]);
    if (proposal.maxEdge) setSteps([{ id: "resize", maxEdge: proposal.maxEdge }, ...(proposal.limit !== undefined ? [{ id: "compress" as const }] : [])]);
    setNote(uploads.length ? "Plan suggested. Check the settings before you run it." : "Plan suggested. Add a file to continue.");
    if (active) scrollToWork();
  }

  async function addFiles(incoming: FileList | File[]) {
    setAlert(""); setNote("");
    const files = Array.from(incoming);
    if (!files.length || busy || jobPending || (view === "batch" && batchRunning)) return;
    const slots = MAX_FILES - uploads.length;
    if (files.length > slots) { setAlert("You can add up to ten files at a time."); return; }
    if (files.some(file => file.size > MAX_BYTES)) { setAlert("Each file must be 30 MB or smaller. Remove the oversized file and try again."); return; }
    setBusy(true);
    setJob(null);
    try {
      const received = await Promise.allSettled(files.map(uploadFile));
      const added = received.flatMap(item => item.status === "fulfilled" ? [item.value] : []);
      if (added.length) {
        setUploads(current => [...current, ...added]);
        if (!uploads.length && goal === "cleanup") setSteps(buildSteps(goal, added[0].format));
        if (view === "workspace" && goal) scrollToWork();
      }
      const failures = received.flatMap((item, index) => item.status === "rejected" ? [files[index].name + ": " + item.reason.message] : []);
      if (failures.length) setAlert(failures.join(" · "));
    } finally { setBusy(false); }
  }

  async function loadSample(key: string) {
    const sample = samples.find(item => item.key === key);
    if (!sample || busy || jobPending || batchRunning) return;
    setSampleOpen(false); setBusy(true); setAlert(""); setNote("");
    try {
      const loaded = await json<Upload[]>("/samples/" + sample.key);
      setUploads(loaded); setPrompt(""); setFocusId(""); setPage(0); setJob(null); setBatchJobs([]);
      setDrafts({}); setBatchReview(false); setBatchSkipped([]);
      setView(sample.goal === "batch" ? "batch" : "workspace");
      setGoal(sample.goal as Goal);
      setLimit(String(sample.limit ?? 2)); setLimitUnit("MB"); setQuality("balanced"); setAdvanced(false);
      setSteps(sample.maxEdge ? [{ id: "resize", maxEdge: sample.maxEdge }] : buildSteps(sample.goal as Goal, loaded[0]?.format, sample.key === "application", sample.key === "email"));
      if (sample.goal === "batch") { setBatchSteps(initialBatch); setBatchPreset("Remove hidden details"); setBatchAdvanced(false); }
      setNote("Fictional sample loaded.");
      scrollToWork();
    } catch (error) { setAlert((error as Error).message); }
    finally { setBusy(false); }
  }

  function approveRegion(box: Region["box"]) {
    const region: Region = { id: "manual-" + crypto.randomUUID(), page, box, label: "Manual region" };
    if (active) editDraft(active.id, draft => ({ ...draft, regions: [...draft.regions, region], selected: [...draft.selected, region.id] }));
  }

  function selectPreviewPage(nextPage: number) {
    setPage(nextPage);
    document.getElementById("inspect-preview")?.scrollIntoView({ block: "nearest", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }

  function useSuggestedFixes() {
    if (!active?.analysis) return;
    const approved = active.analysis.pages.flatMap((item, index) => {
      const remove = !!item.blank || item.duplicateOf !== undefined;
      const rotate = item.suggestedRotation || (item.rotation ? 360 - item.rotation : 0);
      const deskew = item.suggestedDeskew ?? 0;
      return remove || rotate || deskew ? [{ page: index, rotate, deskew, remove }] : [];
    });
    if (approved.length === active.analysis.pageCount && approved.every(fix => fix.remove)) approved[0].remove = false;
    setFixes(approved);
  }

  function changeFile(id: string) {
    setFocusId(id); setPage(0);
    const nextFile = uploads.find(file => file.id === id);
    if (nextFile && nextFile.format !== active?.format && view === "workspace" && (goal === "cleanup" || goal === "convert")) {
      setSteps(buildSteps(goal, nextFile.format));
    }
  }

  function removeFile(id: string) {
    const remaining = uploads.filter(file => file.id !== id);
    setUploads(remaining);
    if (id === active?.id) changeFile("");
    if (id === active?.id && (goal === "cleanup" || goal === "convert")) setSteps(buildSteps(goal, remaining.find(file => file.analysis)?.format));
  }

  function reorder(id: string, newIndex: number) {
    const oldIndex = uploads.findIndex(file => file.id === id);
    if (oldIndex < 0 || newIndex < 0 || newIndex >= uploads.length) return;
    const next = [...uploads];
    next.splice(newIndex, 0, ...next.splice(oldIndex, 1));
    setUploads(next);
  }

  function configured(list: Step[], file = active, perFile = false) {
    const draft = file ? drafts[file.id] ?? emptyDraft : emptyDraft;
    return list.flatMap(step => {
      if (step.id === "compress") return [{ ...step, limit: Math.round(Number(limit) * (limitUnit === "KB" ? 1000 : 1_000_000)), quality }];
      if (step.id === "redact") {
        const approved = [...(file?.analysis?.regions ?? []), ...draft.regions].filter(region => draft.selected.includes(region.id));
        return approved.length ? [{ ...step, regions: approved.map(region => ({ id: region.id, page: region.page, box: region.box, label: region.label })) }] : [];
      }
      if (step.id === "cleanup") return [{ ...step, fixes: draft.fixes }];
      if (perFile && step.id === "convert" && step === list[0] && file?.format === step.format && list.length > 1) return [];
      return [step];
    });
  }

  async function start(list: Step[], ids: string[], pipelineGoal: Goal) {
    setAlert(""); setNote(""); setBusy(true);
    try {
      const created = await json<Job>("/jobs", { uploadIds: ids, goal: pipelineGoal, steps: configured(list, ids.length === 1 ? uploads.find(file => file.id === ids[0]) : active, pipelineGoal === "batch") });
      setJob(created); scrollToWork();
    } catch (error) { setAlert((error as Error).message); }
    finally { setBusy(false); }
  }
  async function cancel(target: Job) {
    try {
      const canceled = await json<Job>("/jobs/" + target.id + "/cancel", {});
      setJob(current => current?.id === target.id ? canceled : current);
      setBatchJobs(current => current.map(item => item.id === canceled.id ? canceled : item));
    } catch (error) { setAlert((error as Error).message); }
  }
  async function deleteJob() {
    if (!job) return;
    setRemoveOpen(false);
    try {
      await json("/jobs/" + job.id, undefined, "DELETE");
      setHistory(current => current.filter(item => item.id !== job.id));
      setJob(null); setUploads(current => current.filter(file => !job.uploadIds.includes(file.id))); setBatchJobs(current => current.filter(item => item.id !== job.id)); changeFile(""); setNote("Job deleted.");
    } catch (error) { setAlert((error as Error).message); }
  }
  async function revisit(item: Job) {
    setAlert("");
    try {
      const latest = await get<Job>("/jobs/" + item.id);
      const found = await Promise.allSettled(latest.uploadIds.map(id => get<Upload>("/uploads/" + id)));
      setUploads(found.flatMap(upload => upload.status === "fulfilled" ? [upload.value] : []));
      const compression = latest.steps.find(step => step.id === "compress");
      const savedRegions = latest.steps.find(step => step.id === "redact")?.regions ?? [];
      setFocusId(""); setPage(0);
      if (latest.uploadIds.length === 1) editDraft(latest.uploadIds[0], () => ({
        regions: savedRegions.filter(region => region.id.startsWith("manual-")),
        selected: savedRegions.map(region => region.id),
        fixes: latest.steps.find(step => step.id === "cleanup")?.fixes ?? [],
      }));
      if (compression?.limit) { setLimitUnit("MB"); setLimit(String(compression.limit / 1_000_000)); setQuality(compression.quality ?? "balanced"); }
      setAdvanced(latest.goal === "custom"); setView("workspace"); setJob(latest); setGoal(latest.goal); setSteps(latest.steps); scrollToWork();
    } catch (error) { setAlert((error as Error).message); }
  }

  function batchApplicability(file: Upload) {
    if (file.status !== "complete") return file.error ?? statusLabel[file.status];
    if (!batchSteps.length) return "Choose operations first";
    if (batchSteps.some(step => step.id === "cleanup") && file.format !== "pdf") return "Page cleanup uses a PDF. Use Rotate files for photos.";
    const draft = drafts[file.id] ?? emptyDraft;
    if (batchSteps.some(step => step.id === "redact") && !draft.selected.length) return "Review what to cover";
    if (batchSteps.some(step => step.id === "cleanup") && !draft.fixes.length) return "Review page changes";
    if (batchSteps.length === 1 && batchSteps[0].id === "convert" && batchSteps[0].format === file.format) return "Already " + formatName[file.format];
    return checkPlan("batch", configured(batchSteps, file, true), [file]).message;
  }

  async function runBatch() {
    setAlert(""); setBusy(true); setBatchReview(false);
    try {
      const skipped = uploads.flatMap(file => {
        const reason = batchApplicability(file);
        return reason ? [{ id: file.id, name: file.name, reason }] : [];
      });
      const applicable = activeUploads.filter(file => !batchApplicability(file));
      const results = await Promise.allSettled(applicable.map(file => json<Job>("/jobs", { uploadIds: [file.id], goal: "batch", steps: configured(batchSteps, file, true) })));
      const jobs = results.flatMap(item => item.status === "fulfilled" ? [item.value] : []);
      const rejected = results.flatMap((item, i) => item.status === "rejected" ? [{ id: applicable[i].id, name: applicable[i].name, reason: (item.reason as Error).message }] : []);
      setBatchJobs(jobs); setBatchSkipped([...skipped, ...rejected]);
      if (rejected.length) setAlert(rejected.map(item => item.name + ": " + item.reason).join(" · "));
    } finally { setBusy(false); }
  }

  function saveRecipe() {
    if (!recipeName.trim() || !batchSteps.length) { setAlert("Enter a recipe name and select steps."); return; }
    const next = [...recipes, { id: crypto.randomUUID(), name: recipeName.trim().slice(0, 60), steps: batchSteps.map(({ fixes, regions, ...step }) => ({ ...step, ...(step.id === "compress" ? { quality } : {}) })), limit: Number(limit) / (limitUnit === "KB" ? 1000 : 1) }];
    localStorage.setItem("fileclinic-recipes", JSON.stringify(next)); setRecipes(next); setRecipeName(""); setNote("Recipe saved in this browser.");
  }

  async function downloadBundle() {
    try {
      const response = await fetch("/api/bundle", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobs: batchJobs.map(item => item.id),
          skipped: batchSkipped,
        }),
      });
      if (!response.ok) throw new Error("The bundle could not be generated.");
      const href = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = href; anchor.download = "fileclinic-batch.zip"; anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch (error) { setAlert((error as Error).message); }
  }

  function changeView(next: View) {
    if (next === "history") openHistory();
    else { setView(next); setAlert(""); setNote(""); }
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function toggleStep(id: "metadata" | "redact" | "ocr" | "compress", enabled: boolean) {
    setSteps(current => {
      const without = current.filter(step => step.id !== id);
      if (!enabled) return without;
      if (id === "redact") return [{ id }, ...without];
      const final = without.find(step => step.id === "compress");
      return final && id !== "compress" ? [...without.filter(step => step.id !== "compress"), { id }, final] : [...without, { id }];
    });
  }

  const latched = view === "workspace" && !!job;
  const combining = steps.some(step => step.id === "combine");
  const jobInputs = combining ? activeUploads : active ? [active] : [];
  const planStatus = goal && active ? checkPlan(goal, configured(steps), jobInputs) : null;
  const needsRegions = goal === "privacy" && editingRedactions && !selected.length;
  const readyToRun = !!planStatus?.plan && !needsRegions && (!combining || activeUploads.length === uploads.length);
  const finalBatch = batchJobs.length > 0 && batchJobs.every(item => !pending(item.status));
  const readyBatch = activeUploads.filter(file => !batchApplicability(file)).length;
  const batchHasRedactions = batchSteps.some(step => step.id === "redact");
  const batchHasFixes = batchSteps.some(step => step.id === "cleanup");
  const redactionDesk = active && <RedactionEditor key={active.id} file={active} page={page} setPage={setPage} regions={allRegions} selected={selected}
    toggle={id => editDraft(active.id, draft => ({ ...draft, selected: draft.selected.includes(id) ? draft.selected.filter(item => item !== id) : [...draft.selected, id] }))}
    selectSuggested={ids => editDraft(active.id, draft => ({ ...draft, selected: [...new Set([...draft.selected, ...ids])] }))}
    add={approveRegion}
    remove={id => editDraft(active.id, draft => ({ ...draft, regions: draft.regions.filter(region => region.id !== id), selected: draft.selected.filter(item => item !== id) }))} />;

  const filePicker = <input type="file" className="sr-only" ref={input} accept=".pdf,.png,.jpg,.jpeg,.webp" multiple tabIndex={-1} aria-label="Choose files" onChange={event => { if (event.target.files) void addFiles(event.target.files); event.target.value = ""; }} />;
  const limitControl = <div className="limit-settings"><div className="limit-controls">
    <label>Maximum file size <span className="input-unit"><input type="number" min={limitUnit === "KB" ? 1 : 0.001} max={limitUnit === "KB" ? 30000 : 30} step="any" value={limit} onChange={event => setLimit(event.target.value)} /><select aria-label="Size unit" value={limitUnit} onChange={event => {
      const unit = event.target.value as "MB" | "KB";
      if (limit) setLimit(String(unit === "KB" ? Number(limit) * 1000 : Number(limit) / 1000));
      setLimitUnit(unit);
    }}><option>MB</option><option>KB</option></select></span></label>
    <label>How much can quality change? <select value={quality} onChange={event => setQuality(event.target.value as Profile)}><option value="lossless">Keep all image detail</option><option value="balanced">Balance size and detail</option><option value="compact">Allow more compression</option></select></label>
  </div><p className="setting-note">{quality === "lossless" ? "If lossless optimization cannot make the file smaller, FileClinic keeps the current encoding." : quality === "balanced" ? "FileClinic tries to preserve detail first. It can lower image quality to reach the limit." : "Smaller output may soften images and fine print."}</p></div>;
  const addButton = <button className="button primary" onClick={() => input.current?.click()} disabled={busy || jobPending || (view === "batch" && batchRunning)}><FolderOpen size={17} /> Browse files</button>;
  const fileList = uploads.length > 0 && <ol className="upload-list">{uploads.map((file, index) => <li key={file.id} draggable={view === "workspace" && uploads.length > 1 && !latched} onDragStart={() => dragId.current = file.id} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); event.stopPropagation(); reorder(dragId.current, index); dragId.current = ""; }}>
    <button className="file-row" aria-current={active?.id === file.id ? "true" : undefined} onClick={() => changeFile(file.id)} disabled={file.status !== "complete"}><span className="file-icon">{file.format === "pdf" ? <FileText size={17} /> : <FileImage size={17} />}</span><span><strong>{file.name}</strong><small>{file.error ?? size(file.bytes)}</small></span></button>
    <span className={"file-state " + file.status}>{pending(file.status) ? <LoaderCircle size={13} className="spin" /> : file.status === "complete" ? <Check size={13} /> : <CircleAlert size={13} />}{statusLabel[file.status]}</span>
    {combining && !latched && <div className="file-move"><button className="icon-button" aria-label={"Move " + file.name + " earlier"} disabled={index === 0} onClick={() => reorder(file.id, index - 1)}><ArrowUp size={13} /></button><button className="icon-button" aria-label={"Move " + file.name + " later"} disabled={index + 1 === uploads.length} onClick={() => reorder(file.id, index + 1)}><ArrowDown size={13} /></button></div>}
    {!latched && <button className="icon-button" aria-label={"Remove " + file.name} onClick={() => removeFile(file.id)}><X size={16} /></button>}
  </li>)}</ol>;

  return <div className="site">
    <header className="site-header"><div className="header-inner">
      <button className="brand" onClick={() => changeView("workspace")} aria-label="FileClinic workspace"><span className="brand-icon"><Activity size={21} strokeWidth={2.6} /></span><span>FileClinic<span className="brand-period">.</span></span></button>
      <nav className="nav" aria-label="Main navigation">
        {([{ id: "workspace", label: "Workspace", icon: PanelsTopLeft }, { id: "batch", label: "Batch", icon: Layers }, { id: "history", label: "History", icon: History }] as const).map(({ id, label, icon: Icon }) => <button key={id} className={view === id ? "active" : ""} aria-current={view === id ? "page" : undefined} onClick={() => changeView(id)}><Icon size={15} />{label}</button>)}
      </nav>
      <div className="header-right"><button className="button samples-button" disabled={busy || jobPending || batchRunning} onClick={() => setSampleOpen(true)}><FlaskConical size={16} /><span>Sample files</span></button><span className="header-divider" /><button className="icon-button theme-button" aria-label={"Switch to " + (theme === "dark" ? "light" : "dark") + " theme"} onClick={changeTheme}>{theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}</button></div>
    </div></header>

    <main className="container">
      {filePicker}
      {view === "workspace" && !latched && <>
        {!uploads.length && <section className="workspace-intro">
          <div><h1>Prepare a file.</h1><p>Choose a task, add your files, and check the result before downloading.</p></div>
        </section>}
        <div className={"workspace-grid task-workspace" + (uploads.length ? " with-files" : "")}>
          <section className="workspace-section">
            <div className="section-heading"><div><h2>Your files</h2><p>{uploads.length ? "Select the file you want to work on." : "Add up to 10 files."}</p></div><UploadCloud size={21} /></div>
            <div className={"dropzone " + (dragging ? "is-dragging" : "") + (uploads.length ? " has-files" : "")}
              onDragEnter={event => { event.preventDefault(); if (event.dataTransfer.types.includes("Files")) { dropDepth.current++; setDragging(true); } }}
              onDragOver={event => event.preventDefault()}
              onDragLeave={event => { event.preventDefault(); dropDepth.current = Math.max(0, dropDepth.current - 1); if (!dropDepth.current) setDragging(false); }}
              onDrop={event => { event.preventDefault(); dropDepth.current = 0; setDragging(false); if (event.dataTransfer.files.length) void addFiles(event.dataTransfer.files); }}>
              {uploads.length ? <>{combining && uploads.length > 1 && <p className="sort-hint">Drag files or use the arrow buttons to change their order.</p>}{fileList}<button className="button secondary" onClick={() => input.current?.click()} disabled={busy}><Plus size={17} /> Add more files</button></> :
                <><span className="upload-mark"><UploadCloud size={30} strokeWidth={1.7} /></span><h3>{busy ? "Adding files…" : "Drag and drop files here"}</h3><p>PDF, JPG, PNG, and WebP <span>·</span> Up to 30 MB each</p>{addButton}</>}
            </div>
            <button className="sample-strip" onClick={() => setSampleOpen(true)} disabled={busy}><span className="goal-icon green"><FlaskConical size={18} /></span><span><strong>Practice with a sample</strong><small>Try a scan, a photo, or several files.</small></span><span className="sample-action">Try a sample <ArrowUpRight size={15} /></span></button>
          </section>

          <section className="workspace-section goals-section">
            <div className="section-heading"><div><h2>What do you want to do?</h2><p>Pick a task to see its settings and expected output.</p></div><Sparkles size={20} /></div>
            <div className="goal-grid">{goals.map(({ id, title, detail, tag, icon: Icon, color }) => <button className={"goal-card " + (goal === id ? "chosen" : "")} key={id} aria-pressed={goal === id} onClick={() => { setPrompt(""); selectGoal(id); if (active) scrollToWork(); }}><span className={"goal-icon " + color}><Icon size={19} strokeWidth={1.9} /></span><span className="goal-copy"><strong>{title}</strong><small>{detail}</small><span className="task-format">{tag}</span></span><ChevronRight size={15} className="goal-arrow" /></button>)}</div>
            <form className="prompt-box" onSubmit={event => { event.preventDefault(); suggest(prompt); }}><Sparkles size={17} /><label className="sr-only" htmlFor="goal-prompt">Describe your goal</label><input id="goal-prompt" value={prompt} onChange={event => setPrompt(event.target.value)} placeholder="Describe a task, e.g. “make one PDF under 2 MB”" maxLength={250} /><button className="icon-button" type="submit" aria-label="Suggest a plan" disabled={!prompt.trim()}><ArrowRight size={18} /></button></form>
            {goal && !uploads.length && <div className="choose-file-next"><span>{goalInfo?.title ?? "Selected task"} is selected.</span><button className="button primary" onClick={() => input.current?.click()} disabled={busy}><FolderOpen size={16} /> Choose files</button></div>}
            <button className="batch-shortcut" onClick={() => changeView("batch")}><Layers size={18} /><span><strong>Apply the same task to several files</strong><small>Get a separate result for each file.</small></span><ChevronRight size={17} /></button>
          </section>
        </div>
      </>}

      {(alert || note) && <div className={alert ? "notice error" : "notice"} role={alert ? "alert" : "status"}>{alert ? <CircleAlert size={17} /> : <Check size={17} />}<span>{alert || note}</span><button className="icon-button" aria-label="Dismiss message" onClick={() => { setAlert(""); setNote(""); }}><X size={15} /></button></div>}

      <div ref={work} className="work-anchor">
      {view === "workspace" && latched && <div className="work-return"><button className="button secondary" onClick={() => { setJob(null); setAlert(""); }}><ChevronRight className="back-icon" size={15} /> {jobPending ? "Back to tasks" : "Edit plan"}</button></div>}
      {view === "workspace" && job && pending(job.status) && <Processing job={job} cancel={() => void cancel(job)} />}
      {view === "workspace" && job?.status === "complete" && <Result key={job.id} job={job} originals={job.uploadIds.flatMap(id => uploads.filter(file => file.id === id))} remove={() => setRemoveOpen(true)} />}
      {view === "workspace" && job && (job.status === "failed" || job.status === "canceled") && <section className="panel processing"><CircleAlert size={32} /><h2>{job.status === "failed" ? "Processing failed" : "Job canceled"}</h2><p>{job.error ?? "Your original files are available in the workspace."}</p><button className="button secondary" onClick={() => setJob(null)}>Review the plan</button></section>}
      {view === "workspace" && !latched && analyzing && <div className="notice" role="status"><LoaderCircle className="spin" size={18} /> Inspecting file signatures, pages, and metadata…</div>}
      {view === "workspace" && !latched && active && <>
        {editingRedactions && <div className="standalone-desk">{redactionDesk}<a className="button secondary" href="#export-settings">Review export settings <ArrowDown size={16} /></a></div>}
        <div className={"work-grid task-editor" + (editingRedactions ? " privacy-editor" : "")}>
          <div>
            <details className="file-inspection" open={!goal || undefined}><summary>File details <span>{formatName[active.format]} · {size(active.bytes, true)}</span></summary><Health file={active} onPage={selectPreviewPage} /></details>
            {!editingRedactions && <section id="inspect-preview" className="panel inspect-preview">
              <div className="panel-heading"><span className="goal-icon neutral"><FileText size={18} /></span><div><h2>File preview</h2><p>{active.name}</p></div></div>
              {editingFixes ? <CleanupPreview file={active} page={page} fix={fixes.find(fix => fix.page === page)} /> : <Preview record={active} page={page} />} 
              {active.analysis!.pageCount > 1 && <PageNav page={page} count={active.analysis!.pageCount} setPage={setPage} />}
            </section>}
          </div>
          <section className="panel plan panel-enter" id="export-settings">
            <div className="panel-heading"><span className="goal-icon green"><FileCheck2 size={19} /></span><div><h2>Review your plan</h2><p>{goalInfo?.title ?? "Choose a task above to see its settings."}</p></div></div>
            {goal && <>
              <p className="plan-inputs">{combining ? activeUploads.length + " files, in the order shown above" : active.name}</p>
              {uploads.length > 1 && !combining && <div className="file-scope"><label>Work on <select value={active.id} onChange={event => changeFile(event.target.value)}>{activeUploads.map(file => <option key={file.id} value={file.id}>{file.name}</option>)}</select></label><button className="text-button" onClick={() => { if (!combining) { setBatchSteps(steps); setBatchPreset(""); } changeView("batch"); }}>Apply one task to many files <ArrowUpRight size={13} /></button></div>}
              {goal === "limit" && <label className="check-line"><input type="checkbox" checked={steps.some(step => step.id === "ocr")} onChange={event => toggleStep("ocr", event.target.checked)} /> Also recognize text {active.format !== "pdf" ? "(exports a PDF)" : ""}</label>}
              {goal === "search" && <p className="setting-note">The output is a searchable PDF. Recognition works best on clear printed English text.</p>}
              {goal === "combine" && <div className="task-toggles">
                <label className="check-line"><input type="checkbox" checked={steps.some(step => step.id === "ocr")} onChange={event => toggleStep("ocr", event.target.checked)} /> Make text searchable</label>
                <label className="check-line"><input type="checkbox" checked={steps.some(step => step.id === "compress")} onChange={event => toggleStep("compress", event.target.checked)} /> Set a maximum file size</label>
              </div>}
              {goal === "privacy" && <div className="task-toggles">
                <label className="check-line"><input type="checkbox" checked={editingRedactions} onChange={event => toggleStep("redact", event.target.checked)} /> Cover visible details</label>
                <label className="check-line"><input type="checkbox" checked={steps.some(step => step.id === "metadata")} onChange={event => toggleStep("metadata", event.target.checked)} /> Clear hidden metadata</label>
                <p className="setting-note">{editingRedactions ? selected.length + " selected. Review suggestions and draw boxes over any missed details." : "Metadata can include location, camera and author information."}</p>
              </div>}
              {(goal === "convert" || goal === "resize") && <label className="check-line"><input type="checkbox" checked={steps.some(step => step.id === "compress")} onChange={event => toggleStep("compress", event.target.checked)} /> Also set a maximum file size</label>}
              {steps.some(step => step.id === "compress") && limitControl}
              {goal === "limit" && active.format === "png" && !steps.some(step => step.id === "ocr") && <label className="conversion-choice">Output format <select value={steps.find(step => step.id === "convert")?.format ?? "png"} onChange={event => {
                const format = event.target.value as Format;
                setSteps(current => [...(format === "png" ? [] : [{ id: "convert" as const, format }]), ...current.filter(step => step.id !== "convert")]);
              }}><option value="png">Keep PNG</option><option value="webp">Use WebP</option><option value="jpeg">Use JPG</option></select><small>PNG uses lossless compression. WebP and JPG can reduce image quality to help meet tight limits. JPG fills transparent areas with white.</small></label>}
              {editingFixes && active.format === "pdf" && <><p className="setting-note">Preview a page by selecting its number. Turn or straighten it, or mark it for removal.</p><button className="button secondary suggest-fixes" onClick={useSuggestedFixes} disabled={!active.analysis!.pages.some(item => item.blank || item.duplicateOf !== undefined || item.rotation || item.suggestedRotation || item.suggestedDeskew)}>Use suggested fixes</button><PageFixes pages={active.analysis!.pages} fixes={fixes} setFixes={setFixes} setPage={setPage} /></>}
              <PlanChain steps={steps.filter(step => advanced || step.id !== "redact" || selected.length)} setSteps={setSteps} add={advanced} editable={advanced} inputFormat={active.format} pageCount={active.analysis!.pageCount} fileCount={uploads.length} onExportPage={setPage} />
              {goal !== "custom" && <button className="text-button advanced-toggle" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}><Settings2 size={15} /> {advanced ? "Hide advanced options" : "Customize steps"}</button>}
              <div className="plan-footer">
                {readyToRun && planStatus?.plan ? <p><strong>You’ll get</strong> {formatName[planStatus.plan.format as Format]} · {planStatus.plan.format === "pdf" ? planStatus.plan.pageCount + (planStatus.plan.pageCount === 1 ? " page" : " pages") : Math.round(planStatus.plan.expectedPages[0].width) + " × " + Math.round(planStatus.plan.expectedPages[0].height) + " px"}</p> : <p className="plan-blocked" role="status">{combining && analyzing ? "Wait for the files to finish checking." : combining && activeUploads.length !== uploads.length ? "Remove any failed files before combining." : needsRegions ? "Select a suggestion or add a box above." : planStatus?.message}</p>}
                <button className="button primary run-button" disabled={!readyToRun || busy} onClick={() => void start(steps, jobInputs.map(file => file.id), goal)}>{busy ? <LoaderCircle className="spin" size={17} /> : <ArrowRight size={18} />} {goal === "convert" ? "Convert file" : goal === "resize" ? "Resize image" : goal === "combine" ? "Create PDF" : "Prepare file"}</button>
              </div>
            </>}
          </section>
        </div>
      </>}

      {view === "batch" && <>
        <div className="view-heading"><h1>Batch processing</h1><p>Choose a task and check which files are ready. Each file gets its own result.</p></div>
        <div className="work-grid batch-work">
          <section className="panel"><div className="panel-heading"><span className="goal-icon lavender"><Files size={18} /></span><div><h2>Batch files</h2><p>Up to ten files per batch.</p></div></div>
            <div className="button-row">{addButton}<button className="button secondary" onClick={() => void loadSample("batch")} disabled={busy || batchRunning}><FlaskConical size={17} /> Load sample batch</button></div>
            {uploads.length > 0 && (finalBatch ? [
              { title: "Verified outputs", files: uploads.filter(file => batchJobs.some(item => item.uploadIds.includes(file.id) && item.report?.passed)) },
              { title: "Needs review or failed", files: uploads.filter(file => !batchJobs.some(item => item.uploadIds.includes(file.id) && item.report?.passed)) },
            ] : [{ title: "File status", files: uploads }]).filter(group => group.files.length).map(group => <div className="batch-group" key={group.title}><h3>{group.title}</h3><div className="batch-cards">{group.files.map(file => {
              const item = batchJobs.find(entry => entry.uploadIds.includes(file.id));
              const stage = item?.events.at(-1)?.stage;
              const label = item ? item.report ? item.report.passed ? "Goal met" : "Needs review" : item.status === "running" && stage
                ? stage === "verify" ? "Verifying output" : stage === "queue" ? "Starting worker" : operations[stage as keyof typeof operations]?.title ?? "Working"
                : statusLabel[item.status] : batchSkipped.find(item => item.id === file.id)?.reason || batchApplicability(file) || "Ready to run";
              const canReview = file.status === "complete" && (batchHasRedactions || (batchHasFixes && file.format === "pdf"));
              function selectBatchFile() {
                changeFile(file.id);
                if (canReview) {
                  setBatchReview(true);
                  requestAnimationFrame(() => document.getElementById("batch-review")?.scrollIntoView({ block: "start" }));
                }
              }
              return <article key={file.id} className={"batch-card" + (active?.id === file.id ? " active" : "")}>
                <div><button className="batch-file-name" disabled={file.status !== "complete"} aria-pressed={active?.id === file.id} onClick={selectBatchFile}>{file.name}</button>
                  <small className={item?.report?.passed || (file.status === "complete" && !label.includes("Review") && !batchApplicability(file)) ? "green-text" : "muted"}>{label}</small>
                  {item?.error && <small className="amber-text">{item.error}</small>}
                </div>
                <div className="batch-file-actions">
                  {item && pending(item.status) ? <button className="text-button" onClick={() => void cancel(item)}>Cancel</button>
                    : item?.report ? <button className="text-button" onClick={() => void revisit(item)}>View result <ArrowUpRight size={14} /></button>
                    : canReview && !batchRunning && <button className="button secondary" onClick={selectBatchFile} aria-label={"Review " + file.name}>Review</button>}
                  {!batchJobs.length && <button className="icon-button" aria-label={"Remove " + file.name} onClick={() => removeFile(file.id)}><X size={15} /></button>}
                </div>
              </article>;
            })}</div></div>)}
            {finalBatch && <button className="button secondary" onClick={downloadBundle}>Download results and skipped-file report</button>}
          </section>
          <section className="panel plan"><div className="panel-heading"><span className="goal-icon green"><BookOpen size={19} /></span><div><h2>Task for each file</h2><p>Each compatible file gets its own result.</p></div></div>
            <button className="text-button" onClick={() => { changeView("workspace"); selectGoal("combine"); }}>Join these files into one PDF <ArrowUpRight size={14} /></button>
            <label className="batch-task-field">Task <select aria-label="Batch task" value={batchPreset} disabled={busy || batchRunning} onChange={event => {
              setBatchPreset(event.target.value); setBatchReview(false); setBatchJobs([]); setBatchSkipped([]);
              const preset = batchPresets[event.target.value];
              if (preset) { setBatchSteps(preset); setBatchAdvanced(false); }
              else setBatchAdvanced(true);
            }}><option value="">Custom steps</option>{Object.keys(batchPresets).map(name => <option key={name}>{name}</option>)}</select></label>
            {(batchHasRedactions || batchHasFixes) && <p className="setting-note">Review each file individually before running. Select a file in the list to see its preview and choices.</p>}
            {recipes.length > 0 && <label className="inline-field">Saved recipes <select defaultValue="" onChange={event => { const recipe = recipes.find(item => item.id === event.target.value); if (recipe) { setBatchSteps(recipe.steps); setBatchPreset(""); setBatchAdvanced(true); setLimitUnit("MB"); setLimit(String(recipe.limit)); setQuality(recipe.steps.find(step => step.id === "compress")?.quality ?? "balanced"); } }}><option value="">Choose recipe</option>{recipes.map(recipe => <option key={recipe.id} value={recipe.id}>{recipe.name}</option>)}</select></label>}
            <PlanChain steps={batchSteps} setSteps={next => { setBatchSteps(next); if (batchAdvanced) setBatchPreset(""); }} add={batchAdvanced} batch editable={batchAdvanced} />
            {batchSteps.some(step => step.id === "compress") && limitControl}
            <button className="text-button advanced-toggle" aria-expanded={batchAdvanced} onClick={() => setBatchAdvanced(!batchAdvanced)}><Settings2 size={15} /> {batchAdvanced ? "Hide recipe settings" : "Customize steps"}</button>
            {batchAdvanced && <div className="recipe-save"><label className="sr-only" htmlFor="recipe-name">Recipe name</label><input id="recipe-name" value={recipeName} maxLength={60} onChange={event => setRecipeName(event.target.value)} placeholder="Recipe name" /><button className="button secondary" onClick={saveRecipe}>Save recipe</button></div>}
            <p className="batch-tally" role="status">{readyBatch} of {uploads.length} ready. {uploads.length > readyBatch ? (uploads.length - readyBatch) + " will be skipped unless you resolve the notes beside those files." : "Ready files run separately."}</p>
            <div className="button-row"><button className="button secondary" disabled={!active || !!batchApplicability(active) || busy || jobPending} onClick={() => { if (active) void start(batchSteps, [active.id], "batch"); }}>Try on {active ? "selected file" : "one file"}</button><button className="button primary" disabled={!activeUploads.some(file => !batchApplicability(file)) || analyzing || busy || batchRunning} onClick={runBatch}><ArrowRight size={18} /> Run {readyBatch || ""} {readyBatch === 1 ? "file" : "files"}</button></div>
          </section>
        </div>
        {batchReview && active && (batchHasRedactions || (batchHasFixes && active.format === "pdf")) && <div id="batch-review" className="batch-review">
          <div className="batch-review-heading"><strong>Review {active.name}</strong><button className="button secondary" onClick={() => { setBatchReview(false); scrollToWork(); }}>Done reviewing</button></div>
          {batchHasRedactions ? redactionDesk : <section className="panel"><CleanupPreview file={active} page={page} fix={fixes.find(fix => fix.page === page)} /><PageNav page={page} count={active.analysis!.pageCount} setPage={setPage} /><button className="button secondary suggest-fixes" onClick={useSuggestedFixes}>Use suggested page fixes</button><PageFixes pages={active.analysis!.pages} fixes={fixes} setFixes={setFixes} setPage={setPage} /></section>}
        </div>}
        {job && pending(job.status) && <Processing job={job} cancel={() => void cancel(job)} />}
        {job?.status === "complete" && <Result key={job.id} job={job} originals={uploads.filter(file => job.uploadIds.includes(file.id))} remove={() => setRemoveOpen(true)} />}
        {(job?.status === "failed" || job?.status === "canceled") && <div className="notice error"><CircleAlert size={17} /> {job.error ?? "Preview canceled."}</div>}
      </>}

      {view === "history" && <><div className="view-heading"><div className="eyebrow"><Clock3 size={15} /> HISTORY</div><h1>Recent jobs.</h1><p>Return to your results and verification reports.</p></div>
        <section className="panel history-list">{history.length ? history.map(item => <button key={item.id} onClick={() => void revisit(item)}><span className="goal-icon green"><FileCheck2 size={19} /></span><span><strong>{item.name}</strong><small>{new Date(item.createdAt).toLocaleString()}</small></span><span className="file-state">{item.report ? item.report.passed ? "Goal met" : "Needs review" : statusLabel[item.status]}</span><ChevronRight size={17} /></button>) : <div className="empty-history"><History size={31} /><h2>No jobs yet</h2><p>Completed and in-progress jobs appear here for up to 24 hours.</p><button className="button secondary" onClick={() => changeView("workspace")}>Go to workspace <ArrowRight size={15} /></button></div>}</section></>}
      </div>
    </main>

    <footer className="site-footer"><div className="container footer-inner"><span className="footer-brand"><Activity size={16} /> FileClinic</span><span><LockKeyhole size={13} /> {isolated === false ? "Local development" : "Isolated processing"} · Guest files expire after 24 hours.</span><button className="text-button" disabled={busy || jobPending || batchRunning} onClick={() => setSampleOpen(true)}>Explore samples <ArrowUpRight size={13} /></button></div></footer>

    {sampleOpen && <Modal title="Explore sample files" onClose={() => setSampleOpen(false)}><p className="muted">Choose a fictional file to try a FileClinic workflow.</p><div className="sample-grid">{samples.map(sample => { const Icon = sampleIcons[sample.key as keyof typeof sampleIcons]; return <button className="goal-card" key={sample.key} onClick={() => void loadSample(sample.key)}><span className="goal-icon green"><Icon size={18} /></span><span className="goal-copy"><strong>{sample.name}</strong><small>{sample.description}</small></span><ArrowUpRight className="goal-arrow" size={15} /></button>; })}</div></Modal>}
    {removeOpen && <Modal title="Delete this job?" onClose={() => setRemoveOpen(false)}><p className="muted">This removes the output and reports. Originals used by other jobs stay available.</p><div className="button-row"><button className="button secondary" onClick={() => setRemoveOpen(false)}>Keep job</button><button className="button danger" onClick={deleteJob}>Delete job</button></div></Modal>}
  </div>;
}
