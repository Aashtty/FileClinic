"use client";

import { useRef, useState } from "react";
import { ArrowDown, ArrowLeftRight, ArrowRight, ArrowUp, Braces, Check, ChevronLeft, ChevronRight, CircleAlert, Download, Expand, FileText, GripVertical, LoaderCircle, Plus, ScanLine, ShieldCheck, Trash2, X } from "lucide-react";
import { operations } from "../lib/registry.mjs";
import { pageSource, size } from "../lib/client";
import type { Fix, Format, Job, Operation, PageInfo, Region, Step, Upload } from "../lib/types";

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return <dialog ref={node => { if (node && !node.open) node.showModal(); dialog.current = node; }} onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === dialog.current) onClose(); }}>
    <div className="modal-inner">
      <div className="modal-title"><h2>{title}</h2><button className="icon-button" aria-label="Close dialog" onClick={onClose}><X size={20} /></button></div>
      {children}
    </div>
  </dialog>;
}

export function Preview({ record, page, regions = [], selected = [], toggle, draw, zoom = 1 }: {
  record: Upload | Job; page: number; regions?: Region[]; selected?: string[]; toggle?: (id: string) => void; draw?: (box: Region["box"]) => void; zoom?: number;
}) {
  const [start, setStart] = useState<[number, number] | null>(null);
  const [end, setEnd] = useState<[number, number] | null>(null);
  const [loadedSource, setLoadedSource] = useState("");
  const raster = useRef<HTMLImageElement>(null);
  const pointer = useRef<number | null>(null);
  const source = pageSource(record, page);
  const point = (event: React.PointerEvent<HTMLDivElement>): [number, number] => {
    const r = raster.current!.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (event.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (event.clientY - r.top) / r.height))];
  };
  const bounds = (a: [number, number], b: [number, number]): Region["box"] =>
    [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  const area = ([x, y, x2, y2]: Region["box"]) => ({ left: (x * 100) + "%", top: (y * 100) + "%", width: ((x2 - x) * 100) + "%", height: ((y2 - y) * 100) + "%" });
  return <div className={"preview-surface" + (zoom > 1 ? " zoomed-preview" : "")}>
    <div className={"image-bounds" + (draw ? " drawing" : "")} style={zoom > 1 ? { width: (zoom * 100) + "%" } : undefined}
      onPointerDown={event => { if (draw && loadedSource === source && event.button === 0 && pointer.current === null) { pointer.current = event.pointerId; event.currentTarget.setPointerCapture(event.pointerId); setStart(point(event)); setEnd(null); } }}
      onPointerMove={event => { if (start && pointer.current === event.pointerId) setEnd(point(event)); }}
      onLostPointerCapture={() => { pointer.current = null; setStart(null); setEnd(null); }}
      onPointerUp={event => {
        if (start && draw && pointer.current === event.pointerId) { const box = bounds(start, point(event)); if (box[2] - box[0] >= .006 && box[3] - box[1] >= .006) draw(box); }
        setStart(null); setEnd(null);
      }}>
      {/* These are authenticated, locally generated file previews. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={raster} src={source} alt={"Page " + (page + 1) + " of " + record.name} draggable={false} onLoad={() => setLoadedSource(source)} />
      {loadedSource === source && regions.filter(region => region.page === page).map(region => <button key={region.id} type="button" style={area(region.box)} className={"region " + (selected.includes(region.id) ? "selected" : "")} aria-label={"Select " + region.label} aria-pressed={selected.includes(region.id)} onClick={() => toggle?.(region.id)} />)}
      {start && end && <span className="region selected" style={area(bounds(start, end))} />}
    </div>
  </div>;
}

export function PageNav({ page, count, setPage }: { page: number; count: number; setPage: (page: number) => void }) {
  return <div className="page-nav">
    <button className="icon-button" onClick={() => setPage(page - 1)} disabled={page <= 0} aria-label="Previous page"><ChevronLeft size={17} /></button>
    <span>Page {Math.min(page + 1, count)} of {count}</span>
    <button className="icon-button" onClick={() => setPage(page + 1)} disabled={page + 1 >= count} aria-label="Next page"><ChevronRight size={17} /></button>
  </div>;
}

export function Health({ file, onPage }: { file: Upload; onPage: (page: number) => void }) {
  const analysis = file.analysis;
  if (!analysis) return null;
  const first = analysis.pages[0];
  const isPdf = file.format === "pdf";
  const issue = analysis.pages.flatMap((page, index) => [
    ...(page.blank ? [{ label: "Blank page", index }] : []),
    ...(page.duplicateOf !== undefined ? [{ label: "Possible duplicate", index }] : []),
    ...(page.rotation || page.suggestedRotation ? [{ label: "Rotation detected", index }] : []),
    ...(page.suggestedDeskew ? [{ label: "Possible skew", index }] : []),
  ]);
  return <section className="panel health panel-enter">
    <div className="panel-heading"><span className="goal-icon green"><ScanLine size={19} /></span><div><h2>File health check</h2><p>{file.name}</p></div></div>
    <p className="health-summary">{isPdf ? analysis.searchable ? analysis.textPages === analysis.pageCount ? "Every page has a searchable text layer." : "Some pages can be searched. The remaining pages have no text layer." : "This PDF has no text layer. Its text can’t currently be searched." : "The image opened successfully. Review the details before preparing it."}</p>
    <dl className="facts">
      <div><dt>File signature</dt><dd>{analysis.signature}</dd></div><div><dt>File size</dt><dd>{size(analysis.bytes, true)}</dd></div>
      <div><dt>{isPdf ? "Pages" : "Dimensions"}</dt><dd>{isPdf ? analysis.pageCount : first.width + " × " + first.height + " px"}</dd></div>
      <div><dt>Orientation</dt><dd>{new Set(analysis.pages.map(page => page.orientation)).size > 1 ? "Mixed" : first.orientation}</dd></div>
      <div><dt>Resolution</dt><dd>{first.dpi ? first.dpi + " DPI" : isPdf ? "Vector or unspecified" : "Pixel dimensions above"}</dd></div>
      <div><dt>Metadata</dt><dd>{analysis.metadata.length ? analysis.metadata.join(", ") : "None detected"}</dd></div>
    </dl>
    {(issue.length > 0 || analysis.warnings.length > 0) && <div className="issues">{issue.map(({ label, index }) => <button key={label + index} className="chip warning" onClick={() => onPage(index)}><CircleAlert size={13} /> {label} · p. {index + 1}</button>)}{analysis.warnings.map(warning => <span key={warning} className="chip warning">{warning}</span>)}</div>}
  </section>;
}

export function CleanupPreview({ file, page, fix }: { file: Upload; page: number; fix?: Fix }) {
  const info = file.analysis?.pages[page];
  if (!info || !fix || fix.remove || (!fix.rotate && !fix.deskew)) return <Preview record={file} page={page} />;
  const quarterTurn = fix.rotate === 90 || fix.rotate === 270;
  const width = quarterTurn ? info.height : info.width;
  const height = quarterTurn ? info.width : info.height;
  const angle = fix.rotate - fix.deskew;
  const cosine = Math.abs(Math.cos(angle * Math.PI / 180));
  const sine = Math.abs(Math.sin(angle * Math.PI / 180));
  const scale = Math.min(width / (info.width * cosine + info.height * sine), height / (info.width * sine + info.height * cosine));
  return <div className="preview-surface">
    <div className="cleanup-page" style={{ width: "min(100%, " + (470 * width / height) + "px)", aspectRatio: width + "/" + height }}>
      {/* The local preview uses the same signed angles and page fit as the PDF worker. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={pageSource(file, page)} alt={"Preview after rotation and deskew, page " + (page + 1)} style={{
        width: (100 * scale * info.width / width) + "%", transform: "translate(-50%, -50%) rotate(" + angle + "deg)",
      }} />
    </div>
  </div>;
}

function DeskewField({ page, value, onChange }: { page: number; value: number; onChange: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <input type="text" inputMode="decimal" aria-label={"Deskew angle for page " + (page + 1)}
    value={draft ?? value} onChange={event => {
      const text = event.target.value;
      if (!/^[+-]?\d*(?:[.,]\d*)?$/.test(text)) return;
      setDraft(text);
      const number = Number(text.replace(",", "."));
      if (text.trim() && Number.isFinite(number) && Math.abs(number) <= 8) onChange(number);
    }} onBlur={() => {
      if (draft === "") onChange(0);
      setDraft(null);
    }} />;
}

export function PageFixes({ pages, fixes, setFixes, setPage }: { pages: PageInfo[]; fixes: Fix[]; setFixes: (fixes: Fix[]) => void; setPage: (page: number) => void }) {
  function update(page: number, change: Partial<Fix>) {
    const current = fixes.find(fix => fix.page === page) ?? { page, rotate: 0, deskew: 0, remove: false };
    const next = { ...current, ...change };
    setFixes([...fixes.filter(fix => fix.page !== page), ...(next.rotate || next.deskew || next.remove ? [next] : [])]);
  }
  return <div className="fixes">
    <p className="setting-note">Turn the page first, then straighten it by up to 8°. Negative angles tilt clockwise. Positive angles tilt counterclockwise.</p>
    {pages.map((page, i) => {
      const fix = fixes.find(item => item.page === i);
      return <div className="fix-row" key={i}>
        <button onClick={() => setPage(i)} className="text-button">Page {i + 1}</button>
        <span className="muted">{page.blank ? "Blank" : page.duplicateOf !== undefined ? "Matches p. " + (page.duplicateOf + 1) : page.suggestedRotation ? "Possible rotation" : page.suggestedDeskew ? "Possible skew" : page.orientation}</span>
        <label>Turn <select value={fix?.rotate ?? 0} onChange={event => { setPage(i); update(i, { rotate: Number(event.target.value) }); }}><option value={0}>0°</option><option value={90}>90°</option><option value={180}>180°</option><option value={270}>270°</option></select></label>
        <label>Deskew ° <DeskewField page={i} value={fix?.deskew ?? 0} onChange={deskew => { setPage(i); update(i, { deskew }); }} /></label>
        <label><input type="checkbox" checked={fix?.remove ?? false} onChange={event => update(i, { remove: event.target.checked })} /> Remove</label>
      </div>;
    })}
  </div>;
}

const operationKeys = Object.keys(operations) as Operation[];
export function PlanChain({ steps, setSteps, add, batch, editable, inputFormat, pageCount = 1, fileCount = 0, onExportPage }: {
  steps: Step[]; setSteps: (steps: Step[]) => void; add: boolean; batch?: boolean; editable?: boolean;
  inputFormat?: Format; pageCount?: number; fileCount?: number; onExportPage?: (page: number) => void;
}) {
  const [value, setValue] = useState<Operation | "">("");
  const drag = useRef<number | null>(null);
  const mustStart = (step: Step) => ["combine", "cleanup", "redact"].includes(step.id);
  function reordered(from: number, to: number) {
    if (to < 0 || to >= steps.length) return null;
    const next = [...steps];
    next.splice(to, 0, ...next.splice(from, 1));
    return next.some((step, index) => (mustStart(step) && index !== 0) || (step.id === "compress" && index !== next.length - 1)) ? null : next;
  }
  function move(from: number, to: number) {
    const next = reordered(from, to);
    if (next) setSteps(next);
  }
  function update(id: Operation, change: Partial<Step>) {
    setSteps(steps.map(item => item.id === id ? { ...item, ...change } : item));
  }
  function append(id: Operation) {
    const source = steps.slice().reverse().find(step => ["combine", "ocr", "convert"].includes(step.id));
    const current = source ? source.id === "convert" ? source.format : "pdf" : inputFormat;
    const step: Step = id === "convert" ? { id, format: current === "png" ? "jpeg" : "png", page: 0, dpi: 150 }
      : id === "rotate" ? { id, degrees: 90 } : id === "resize" ? { id, maxEdge: 1600 } : { id };
    if (mustStart(step)) setSteps([step, ...steps]);
    else if (id !== "compress" && steps.at(-1)?.id === "compress") setSteps([...steps.slice(0, -1), step, steps.at(-1)!]);
    else setSteps([...steps, step]);
    setValue("");
  }
  const canAdd = (id: Operation) => !steps.some(step => step.id === id) &&
    (!["combine", "cleanup", "redact"].includes(id) || (!steps.some(mustStart) &&
      (id === "combine" ? !batch && fileCount >= 2 : batch || id !== "cleanup" || inputFormat === "pdf")));
  const available = operationKeys.filter(canAdd);
  return <>
    <ol className={"chain" + (editable ? "" : " chain-simple")}>
      {steps.map((step, index) => {
        const source = steps.slice(0, index).reverse().find(item => ["combine", "ocr", "convert"].includes(item.id));
        const format = source ? source.id === "convert" ? source.format : "pdf" : inputFormat;
        return <li className="chain-card" key={step.id} onDragOver={event => { if (editable) event.preventDefault(); }} onDrop={() => { if (drag.current !== null) move(drag.current, index); drag.current = null; }}>
          {editable && <span className="chain-handle" draggable onDragStart={() => drag.current = index} aria-hidden><GripVertical size={17} /></span>}
          <div className="chain-copy"><strong>{operations[step.id].title}</strong><p>{operations[step.id].description}</p>
            {editable && <span className="step-risk">{operations[step.id].risk}</span>}
            {step.id === "rotate" && <label className="inline-field">Turn clockwise <select value={step.degrees ?? 90} onChange={event => update("rotate", { degrees: Number(event.target.value) })}>{[90, 180, 270].map(degrees => <option key={degrees} value={degrees}>{degrees}°</option>)}</select></label>}
            {step.id === "resize" && <label className="inline-field">Longest side <input type="number" min={32} max={8000} value={step.maxEdge || ""} onChange={event => update("resize", { maxEdge: Number(event.target.value) })} /> pixels</label>}
            {step.id === "convert" && <div className="conversion-settings"><label className="inline-field">Save as <select value={step.format ?? "png"} onChange={event => update("convert", { format: event.target.value as Format, page: step.page ?? 0, dpi: step.dpi ?? 150 })}>
              {([["png", "PNG"], ["jpeg", "JPG"], ["webp", "WebP"], ["pdf", "PDF"]] as const).filter(([id]) => id !== format || id === step.format).map(([id, label]) => <option key={id} value={id} disabled={id === format}>{label}</option>)}
            </select></label>
              {format === "pdf" && <><label className="inline-field">Page to export <input type="number" min={1} max={source ? 40 : pageCount} value={(step.page ?? 0) + 1} onChange={event => {
                const page = Math.max(0, Number(event.target.value) - 1);
                update("convert", { page, dpi: step.dpi ?? 150 });
                if (page < pageCount) onExportPage?.(page);
              }} /></label><label className="inline-field">Image detail <select value={step.dpi ?? 150} onChange={event => update("convert", { page: step.page ?? 0, dpi: Number(event.target.value) })}><option value={96}>96 DPI (screen)</option><option value={150}>150 DPI (standard)</option><option value={300}>300 DPI (higher detail)</option></select></label></>}
              {batch && !format && step.format !== "pdf" && <p>For PDFs, exports the first page at 150 DPI.</p>}
              {step.format === "jpeg" && <p>JPG fills transparent areas with white.</p>}
              {format === "pdf" && <p>Exports one page as pixels, with a maximum edge of 4,000 pixels.</p>}
            </div>}
          </div>
          {editable && <div className="chain-buttons">
            <button className="icon-button" aria-label={"Move " + operations[step.id].title + " earlier"} onClick={() => move(index, index - 1)} disabled={!reordered(index, index - 1)}><ArrowUp size={14} /></button>
            <button className="icon-button" aria-label={"Move " + operations[step.id].title + " later"} onClick={() => move(index, index + 1)} disabled={!reordered(index, index + 1)}><ArrowDown size={14} /></button>
            <button className="icon-button" aria-label={"Remove " + operations[step.id].title} onClick={() => setSteps(steps.filter(item => item.id !== step.id))}><X size={14} /></button>
          </div>}
        </li>;
      })}
    </ol>
    {add && available.length > 0 && <div className="add-step"><label htmlFor="operation">Add a step</label><select id="operation" value={available.includes(value as Operation) ? value : ""} onChange={event => setValue(event.target.value as Operation | "")}><option value="">Choose a step</option>{available.map(id => <option key={id} value={id}>{operations[id].title}</option>)}</select><button className="button secondary" disabled={!available.includes(value as Operation)} onClick={() => value && append(value)}><Plus size={16} /> Add</button></div>}
  </>;
}

export function Processing({ job, cancel }: { job: Job; cancel: () => void }) {
  const stages = ["queue", ...job.steps.map(step => step.id), "verify"];
  return <section className="panel processing panel-enter" aria-live="polite">
    <span className="processing-mark"><LoaderCircle size={31} className="spin" /></span>
    <h2>{job.status === "queued" ? "Waiting for a worker" : "Preparing your file"}</h2>
    <p className="muted">{job.name}</p>
    <ol className="processing-steps">{stages.map(id => {
      const latest = job.events.findLast(event => event.stage === id);
      return <li key={id} className={latest?.state ?? ""}><span>{latest?.state === "done" ? <Check size={15} /> : latest?.state === "running" ? <LoaderCircle className="spin" size={15} /> : <span className="empty-dot" />}</span>{id === "queue" ? "Queue" : id === "verify" ? "Independently verify output" : operations[id as Operation].title}</li>;
    })}</ol>
    <button className="button secondary" onClick={cancel}>Cancel job</button>
  </section>;
}

export function Result({ job, originals, remove }: { job: Job; originals: Upload[]; remove: () => void }) {
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState("");
  const [zoom, setZoom] = useState<{ record: Upload | Job; page: number } | null>(null);
  const report = job.report;
  if (!report) return null;
  const extractedPage = job.steps.find(step => step.id === "convert" && step.page !== undefined)?.page;
  const allOriginalPages = originals.flatMap(file => Array.from({ length: file.analysis?.pageCount ?? 0 }, (_, pageIndex) => ({ file, page: pageIndex })));
  const keptPages = allOriginalPages.filter((_, i) => !job.steps.find(step => step.id === "cleanup")?.fixes?.some(fix => fix.page === i && fix.remove));
  const originalPages = extractedPage === undefined ? allOriginalPages : keptPages.slice(extractedPage, extractedPage + 1);
  const retained = extractedPage === undefined ? keptPages : originalPages;
  const before = originalPages[page];
  const mapped = retained.findIndex(item => item === before);
  const outputPage = before && mapped < 0 ? -1 : mapped >= 0 ? mapped : page;
  const count = Math.max(originalPages.length, report.analysis.pageCount);
  const originalBytes = originals.length ? originals.reduce((sum, file) => sum + file.bytes, 0) : undefined;
  const savings = originalBytes ? Math.round((1 - report.analysis.bytes / originalBytes) * 100) : 0;
  const match = query.trim() ? report.text.toLowerCase().indexOf(query.trim().toLowerCase()) : -1;
  return <div className="result panel-enter">
    <div className="result-heading">
      <div className={"goal-outcome " + (report.passed ? "success" : "review")}>{report.passed ? <ShieldCheck size={21} /> : <CircleAlert size={21} />}{report.passed ? "Goal met" : "Needs review"}</div>
      <h2>{report.passed ? "Your file is ready" : "Check your result"}</h2><p className="muted file-label">{job.outputName}{savings ? <span className="size-change"> · {Math.abs(savings)}% {savings > 0 ? "smaller" : "larger"}</span> : null}</p>
      <div className="result-primary"><a className="button primary" href={"/api/jobs/" + job.id + "/download"}><Download size={17} /> Download {report.passed ? "prepared file" : "result for review"}</a><a href="#verification-checks" className="button secondary">See verification checks</a></div>
      {!report.passed && <p className="result-warning">{report.checks.filter(check => !check.passed).map(check => check.detail).join(" ")}</p>}
    </div>
    <div className="comparison">
      <section className="panel compare-panel"><div className="compare-title"><div><strong>Original</strong><small>{size(originalBytes, true)}</small></div>{before && <button className="icon-button" aria-label="Expand original preview" onClick={() => setZoom({ record: before.file, page: before.page })}><Expand size={17} /></button>}</div>
        {before ? <Preview record={before.file} page={before.page} /> : <div className="preview-surface empty-preview">Original unavailable</div>}
        <div className="compare-foot">{extractedPage !== undefined && before ? "Source page " + (before.page + 1) : allOriginalPages.length === 1 ? "1 page or image" : (allOriginalPages.length || "—") + " pages"} <span>·</span> {originals.some(file => file.analysis?.searchable) ? "Text layer found" : "No text layer found"}</div>
      </section>
      <span className="compare-arrow" aria-hidden><ArrowLeftRight size={17} /></span>
      <section className="panel compare-panel"><div className="compare-title"><div><strong>Result</strong><small>{size(report.analysis.bytes, true)}</small></div>{outputPage >= 0 && outputPage < report.analysis.pageCount && <button className="icon-button" aria-label="Expand result preview" onClick={() => setZoom({ record: job, page: outputPage })}><Expand size={17} /></button>}</div>
        {outputPage >= 0 && outputPage < report.analysis.pageCount ? <Preview record={job} page={outputPage} /> : <div className="preview-surface empty-preview">Page removed</div>}
        <div className="compare-foot">{report.analysis.pageCount} pages <span>·</span> {report.analysis.searchable ? "Text layer found" : "No text layer found"}</div>
      </section>
    </div>
    {count > 1 && <div className="center"><PageNav page={page} count={count} setPage={setPage} /></div>}
    {!!originals.length && <details className="result-originals"><summary>Original file health</summary>
      {originals.map((file, index) => <Health key={file.id} file={file} onPage={target => {
        setPage(originals.slice(0, index).reduce((sum, source) => sum + (source.analysis?.pageCount ?? 0), 0) + target);
        setZoom({ record: file, page: target });
      }} />)}
    </details>}
    <div className="result-details" id="verification-checks">
      <section className="panel"><h3>What was checked</h3><ul className="checks">{report.checks.map(check => <li key={check.label}><span className={check.passed ? "green-text" : "amber-text"}>{check.passed ? <Check size={18} /> : <CircleAlert size={18} />}</span><div><strong>{check.label}</strong><p>{check.detail}</p></div></li>)}</ul></section>
      <section className="panel"><h3>What changed</h3><ul className="operation-summary">{report.operations.map(operation => <li key={operation.id}>{operations[operation.id].title}</li>)}</ul><p className="quality"><strong>Visual quality</strong><span>{report.quality}</span></p>
        {report.measurements.length > 0 && <dl className="size-candidates">{report.measurements.map((value, index) => <div key={value.label + index}><dt>{value.label}</dt><dd>{size(value.bytes, true)}</dd></div>)}</dl>}
        {report.warnings.map(warning => <p className="warning-copy" key={warning}><CircleAlert size={16} />{warning}</p>)}
      </section>
    </div>
    {report.analysis.searchable && <section className="panel text-search"><h3>Search the extracted text</h3><label className="sr-only" htmlFor="search-text">Search the output text</label><input id="search-text" placeholder="Try a word from the document" value={query} onChange={event => setQuery(event.target.value)} />{query.trim() && <p role="status">{match < 0 ? "No matching text found." : <>Found “{query.trim()}” in the extracted text. <span className="muted">{report.text.slice(Math.max(0, match - 34), match + query.trim().length + 40)}</span></>}</p>}</section>}
    <div className="result-actions">
      <a className="button secondary" href={"/api/jobs/" + job.id + "/report.txt"}><FileText size={16} /> Text report</a>
      <a className="button secondary" href={"/api/jobs/" + job.id + "/report.json"}><Braces size={16} /> JSON</a>
      <button className="button subtle" onClick={remove}><Trash2 size={16} /> Delete job</button>
    </div>
    {zoom && <Modal title={"Page " + (zoom.page + 1) + " · " + zoom.record.name} onClose={() => setZoom(null)}><Preview record={zoom.record} page={zoom.page} /><a className="text-button full-size-link" href={pageSource(zoom.record, zoom.page)} target="_blank" rel="noreferrer">Open full-size preview <ArrowRight size={15} /></a><a className="text-button full-size-link" href={"/api/" + ("uploadIds" in zoom.record ? "jobs/" : "uploads/") + zoom.record.id + "/download"}>Download source file <Download size={15} /></a></Modal>}
  </div>;
}
