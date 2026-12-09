"use client";

import { useState } from "react";
import type { BatchInfo } from "@/lib/api";
import { formatDuration } from "@/lib/format";

const STATUS: Record<BatchInfo["status"], { label: string; badge: string }> = {
  queued: { label: "Queued", badge: "grey" },
  running: { label: "Running", badge: "violet" },
  done: { label: "Done", badge: "green" },
  failed: { label: "Failed", badge: "red" },
  split: { label: "Split for retry", badge: "amber" },
};

const TOOLS: Record<string, string> = { run_queue: "Load", retry_failed: "Retry", load_missing: "Repair" };

type Filter = "all" | "problems" | "running";

/** Every batch with its tries and errors. Failed batches are split into smaller ones on retry. */
export function BatchTable({ batches }: { batches: BatchInfo[] }) {
  const [filter, setFilter] = useState<Filter>("all");
  if (!batches.length) return null;
  const problems = batches.filter((b) => b.status === "failed" || b.status === "split" || b.attempts > 1 || b.parent);
  const shown = filter === "problems" ? problems : filter === "running" ? batches.filter((b) => b.status === "running" || b.status === "queued") : batches;
  const count = (s: BatchInfo["status"]) => batches.filter((b) => b.status === s).length;

  return (
    <section className="batches" aria-label="Batches">
      <header>
        <h2>Batches</h2>
        <span className="muted">{count("done")} done · {count("running") + count("queued")} waiting · {count("failed")} failed · {count("split")} split</span>
        <div className="filter" role="group" aria-label="Show">
          {(["all", "problems", "running"] as Filter[]).map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === "all" ? `All ${batches.length}` : f === "problems" ? `Retries and failures ${problems.length}` : "In progress"}
            </button>
          ))}
        </div>
      </header>
      <div className="batch-scroll">
        <table className="export-tables">
          <thead>
            <tr><th>Batch</th><th>Step</th><th>Table</th><th className="num">Rows</th><th className="num">Tries</th><th className="num">Time</th><th>Status</th></tr>
          </thead>
          <tbody>
            {shown.map((b) => (
              <tr key={b.id} className={b.parent ? "child" : ""}>
                <td><code>{b.id}</code></td>
                <td className="muted">{TOOLS[b.tool] ?? b.tool}</td>
                <td>{b.table}</td>
                <td className="num">{b.rows.toLocaleString("en")}<span className="muted"> ({b.firstRow}–{b.lastRow})</span></td>
                <td className="num">{b.attempts}</td>
                <td className="num muted">{b.durationMs !== undefined ? formatDuration(b.durationMs) : ""}</td>
                <td>
                  <span className={`badge ${STATUS[b.status].badge}`}>{STATUS[b.status].label}</span>
                  {b.error && <span className="error-text batch-error">{b.error}</span>}
                </td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={7} className="muted">Nothing here.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}
