"use client";

import { useState } from "react";
import { Check, ScanLine, SquareDashed, Trash2, ZoomIn } from "lucide-react";
import { PageNav, Preview } from "./workflow";
import type { Region, Upload } from "../lib/types";

export function RedactionEditor({ file, page, setPage, regions, selected, toggle, selectSuggested, add, remove }: {
  file: Upload; page: number; setPage: (page: number) => void; regions: Region[];
  selected: string[]; toggle: (id: string) => void; selectSuggested: (ids: string[]) => void;
  add: (box: Region["box"]) => void; remove: (id: string) => void;
}) {
  const [drawing, setDrawing] = useState(false);
  const [box, setBox] = useState<Region["box"] | null>(null);
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState("");
  const onPage = regions.filter(region => region.page === page);
  const suggestions = onPage.filter(region => !region.id.startsWith("manual-") && !selected.includes(region.id));
  const preview = box ? [...regions, { id: "draft", page, box, label: "Unconfirmed box" }] : regions;
  const changePage = (next: number) => { setBox(null); setDrawing(false); setError(""); setPage(next); };
  function cancel() { setBox(null); setDrawing(false); setError(""); }
  return <section id="inspect-preview" className="redaction-desk panel" onKeyDown={event => { if (event.key === "Escape") cancel(); }}>
    <div className="redaction-toolbar">
      <div><h2>Cover private information</h2><p>{file.name}</p></div>
      {file.analysis!.pageCount > 1 && <PageNav page={page} count={file.analysis!.pageCount} setPage={changePage} />}
      <label className="zoom-control"><ZoomIn size={16} /> <select aria-label="Preview zoom" value={zoom} onChange={event => setZoom(Number(event.target.value))}><option value={1}>Fit</option><option value={1.5}>150%</option><option value={2}>200%</option></select></label>
    </div>
    <div className="redaction-work">
      <div className="redaction-canvas">
        <div className="box-toolbar">
          {box ? <><button className="button primary" onClick={() => { add(box); cancel(); }}><Check size={16} /> Add this box</button><button className="button secondary" onClick={() => { setBox(null); setDrawing(true); }}>Redraw</button><button className="text-button" onClick={cancel}>Discard</button></> :
            <button className={"button " + (drawing ? "primary" : "secondary")} aria-pressed={drawing} onClick={() => drawing ? cancel() : setDrawing(true)}><SquareDashed size={18} />{drawing ? "Cancel drawing" : "Draw a box"}</button>}
          <span role="status">{box ? "Check the placement before adding it." : drawing ? "Drag directly on the file." : "Use a box for details the suggestions missed."}</span>
        </div>
        <Preview key={file.id + ":" + page} record={file} page={page} regions={preview} selected={selected} zoom={zoom} toggle={id => { if (id !== "draft") toggle(id); }} draw={drawing ? candidate => { setBox(candidate); setDrawing(false); } : undefined} />
      </div>
      <aside className="redaction-list">
        <h3>Review page {page + 1}</h3>
        <p>{selected.length} selected across this file. Selected areas are covered in black.</p>
        {!!suggestions.length && <button className="text-button" onClick={() => selectSuggested(suggestions.map(region => region.id))}><ScanLine size={15} /> Select suggestions on this page</button>}
        {!onPage.length && <p>There are no suggestions on this page. Use <strong>Draw a box</strong> to cover something manually.</p>}
        <ul>{onPage.map(region => <li key={region.id}>
          <label><input type="checkbox" checked={selected.includes(region.id)} onChange={() => toggle(region.id)} /><span><strong>{region.label}</strong>{region.text && <small>{region.text}</small>}</span></label>
          {region.id.startsWith("manual-") && <button className="icon-button" aria-label="Delete drawn box" onClick={() => remove(region.id)}><Trash2 size={15} /></button>}
        </li>)}</ul>
        <details><summary>Enter a box by coordinates</summary><form onSubmit={event => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const [x, y, width, height] = ["left", "top", "width", "height"].map(key => Number(fields.get(key)) / 100);
          if (x + width > 1 || y + height > 1) { setError("The box must fit inside the page."); return; }
          setError(""); setDrawing(false); setBox([x, y, x + width, y + height]); event.currentTarget.reset();
        }}><div className="coordinate-grid">{["left", "top", "width", "height"].map(key => <label key={key}>{key} %<input name={key} type="number" required min={["width", "height"].includes(key) ? 1 : 0} max={100} step="0.1" /></label>)}</div>
          {error && <p role="alert">{error}</p>}<button className="button secondary" type="submit">Preview box</button></form></details>
      </aside>
    </div>
  </section>;
}
