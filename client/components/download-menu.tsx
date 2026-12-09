"use client";

import { useEffect, useRef, useState } from "react";
import { downloadUrl } from "@/lib/api";
import { Icon } from "./icons";

const FORMATS = [{ id: "csv", label: "CSV", detail: "One .csv per table, with schema.json, in a zip" }] as const;

/** Download button with a format choice. All tables of a version as one zip. */
export function DownloadMenu({ project, versions, initial }: { project: string; versions: string[]; initial?: string }) {
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<(typeof FORMATS)[number]["id"]>("csv");
  const [version, setVersion] = useState(initial ?? versions[0] ?? "");
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  if (!versions.length) return null;

  return (
    <div className="menu" ref={root}>
      <button type="button" className="button with-icon" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="download" />Download
      </button>
      {open && (
        <div className="menu-list download-panel" role="dialog" aria-label="Download">
          <p className="panel-title">Format</p>
          {FORMATS.map((f) => (
            <label key={f.id} className="format-option">
              <input type="radio" name="format" checked={format === f.id} onChange={() => setFormat(f.id)} />
              <span><strong>{f.label}</strong><span className="muted">{f.detail}</span></span>
            </label>
          ))}
          {versions.length > 1 && !initial && (
            <>
              <label className="panel-title" htmlFor="download-version">Version</label>
              <select id="download-version" value={version} onChange={(e) => setVersion(e.target.value)}>
                {versions.map((v, i) => <option key={v} value={v}>{v}{i === 0 ? " (latest)" : ""}</option>)}
              </select>
            </>
          )}
          <a className="button primary with-icon download-go" href={downloadUrl(project, version, format)} download onClick={() => setOpen(false)}>
            <Icon name="download" />Download {version} as zip
          </a>
        </div>
      )}
    </div>
  );
}
