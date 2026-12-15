"use client";

import { useState } from "react";
import type { BatchInfo } from "@/lib/api";
import { formatDuration } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { Text } from "@/lib/translate";

const STATUS: Record<BatchInfo["status"], { label: Text; badge: string }> = {
  queued: { label: "Queued", badge: "grey" },
  running: { label: "Running", badge: "violet" },
  done: { label: "Done", badge: "green" },
  failed: { label: "Failed", badge: "red" },
  split: { label: "Split for retry", badge: "amber" },
};

const TOOLS: Record<string, Text> = { run_queue: "Load", retry_failed: "Retry", load_missing: "Repair" };

type Filter = "all" | "problems" | "running";

/** Every batch with its tries and errors. Failed batches are split into smaller ones on retry. */
export function BatchTable({ batches }: { batches: BatchInfo[] }) {
  const { tr, msg } = useI18n();
  const [filter, setFilter] = useState<Filter>("all");
  if (!batches.length) return null;
  const problems = batches.filter((b) => b.status === "failed" || b.status === "split" || b.attempts > 1 || b.parent);
  const shown = filter === "problems" ? problems : filter === "running" ? batches.filter((b) => b.status === "running" || b.status === "queued") : batches;
  const count = (s: BatchInfo["status"]) => batches.filter((b) => b.status === s).length;

  return (
    <section className="batches" aria-label={tr("Batches")}>
      <header>
        <span className="muted">{[tr("{n} done", { n: count("done") }), tr("{n} waiting", { n: count("running") + count("queued") }), tr("{n} failed", { n: count("failed") }), tr("{n} split", { n: count("split") })].join(" · ")}</span>
        <div className="filter" role="group" aria-label={tr("Show")}>
          {(["all", "problems", "running"] as Filter[]).map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === "all" ? tr("All {n}", { n: batches.length }) : f === "problems" ? tr("Retries and failures {n}", { n: problems.length }) : tr("In progress")}
            </button>
          ))}
        </div>
      </header>
      <div className="batch-scroll">
        <table className="export-tables">
          <thead>
            <tr><th>{tr("Batch")}</th><th>{tr("Step")}</th><th>{tr("Table")}</th><th className="num">{tr("Rows")}</th><th className="num">{tr("Tries")}</th><th className="num">{tr("Time")}</th><th>{tr("Status")}</th></tr>
          </thead>
          <tbody>
            {shown.map((b) => (
              <tr key={b.id} className={b.parent ? "child" : ""}>
                <td><code>{b.id}</code></td>
                <td className="muted">{TOOLS[b.tool] ? tr(TOOLS[b.tool]) : b.tool}</td>
                <td>{b.table}</td>
                <td className="num">{b.rows.toLocaleString("en")}<bdi className="muted" dir="ltr"> ({b.firstRow}–{b.lastRow})</bdi></td>
                <td className="num">{b.attempts}</td>
                <td className="num muted">{b.durationMs !== undefined ? formatDuration(b.durationMs) : ""}</td>
                <td>
                  <span className={`badge ${STATUS[b.status].badge}`}>{tr(STATUS[b.status].label)}</span>
                  {b.error && <span className="error-text batch-error" dir="auto">{msg(b.error)}</span>}
                </td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={7} className="muted">{tr("Nothing here.")}</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}
