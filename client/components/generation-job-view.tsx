"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { errorMessage, filePage, getGenerationJob, type GenerationDetail } from "@/lib/api";
import { formatDuration, formatTime } from "@/lib/format";
import { ActivityList } from "./activity-list";
import { InlineCode } from "./inline-code";

const POLL_MS = 1000;
const STEPS: Record<string, string> = { guardrail: "Checking the request", intake: "Understanding the request", research: "Designing the schema", generate: "Generating data" };
const STATUS: Record<string, { label: string; badge: string }> = {
  running: { label: "Running", badge: "violet" },
  done: { label: "Done", badge: "green" },
  partial: { label: "Some rows failed", badge: "amber" },
  rejected: { label: "Blocked", badge: "red" },
  failed: { label: "Failed", badge: "red" },
};

/** One data generation run: request, tables, generator batches and every agent step. */
export function GenerationJobView({ id }: { id: string }) {
  const [job, setJob] = useState<GenerationDetail | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setJob(await getGenerationJob(id));
      setError("");
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const running = job?.status === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [running, load]);

  if (!job) return <section className="page export">{error ? <p className="notice error">{error}</p> : <p className="muted">Loading…</p>}</section>;

  const merges = job.activity.filter((a) => a.tool === "merge_parts");
  const status = STATUS[job.status] ?? { label: job.status, badge: "grey" };

  return (
    <section className="page export">
      <header className="export-head">
        <div>
          <p className="crumbs"><Link href="/jobs">Jobs</Link> / Data generation</p>
          <h1>Generate {job.project}{job.version && <span className="muted"> / {job.version}</span>}</h1>
          <p className="muted"><Link href={`/${job.conversationId}`}>Open chat: {job.title}</Link></p>
        </div>
        <span className={`badge ${status.badge}`}>{status.label}</span>
      </header>
      {running && <p className="working"><span className="spinner" />{STEPS[job.step]}</p>}
      {error && <p className="notice error">{error}</p>}
      {job.request && <blockquote className="job-request"><InlineCode text={job.request} /></blockquote>}
      {job.text && <p className={job.status === "failed" || job.status === "rejected" ? "error-text" : ""}>{job.text}</p>}

      {job.result && (
        <table className="export-tables">
          <thead><tr><th>Table</th><th className="num">Requested</th><th className="num">Written</th></tr></thead>
          <tbody>
            {job.result.tables.map((t) => (
              <tr key={t.name}>
                <td><Link href={filePage(`${job.project}/${job.result!.version}/${t.name}.csv`)}>{t.name}</Link></td>
                <td className="num">{t.requestedRows.toLocaleString("en")}</td>
                <td className="num">{t.writtenRows.toLocaleString("en")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {(job.batchList.length > 0 || merges.length > 0) && (
        <section className="batches" aria-label="Batches">
          <header>
            <h2>Batches</h2>
            <span className="muted">{job.batchList.length} generator batches, {job.batchList.filter((b) => b.error).length} failed, {merges.length} merges</span>
          </header>
          <div className="batch-scroll">
            <table className="export-tables">
              <thead><tr><th>Step</th><th>File</th><th className="num">Rows</th><th>Columns</th><th className="num">Time</th><th>Status</th></tr></thead>
              <tbody>
                {job.batchList.map((b, i) => (
                  <tr key={i}>
                    <td className="muted">Generate</td>
                    <td><code>{b.file}</code></td>
                    <td className="num">{b.rows.toLocaleString("en")}<span className="muted"> ({b.firstRow}–{b.firstRow + b.rows - 1})</span></td>
                    <td className="muted">{b.columns}</td>
                    <td className="num muted">{b.durationMs !== undefined ? formatDuration(b.durationMs) : ""}</td>
                    <td>
                      <span className={`badge ${b.error ? "red" : "green"}`}>{b.error ? "Failed" : "Done"}</span>
                      {b.error && <span className="error-text batch-error">{b.error}</span>}
                    </td>
                  </tr>
                ))}
                {merges.map((m, i) => (
                  <tr key={`m${i}`}>
                    <td className="muted">Merge</td>
                    <td><code>{String(m.params?.file ?? "")}</code></td>
                    <td className="num">{Number(m.params?.rows ?? 0).toLocaleString("en")}</td>
                    <td className="muted">{String(m.params?.parts ?? "")} parts</td>
                    <td className="num muted">{m.durationMs !== undefined ? formatDuration(m.durationMs) : ""}</td>
                    <td>
                      <span className={`badge ${m.error ? "red" : "green"}`}>{m.error ? "Failed" : "Done"}</span>
                      {m.error && <span className="error-text batch-error">{m.error}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <ActivityList activity={job.activity} open={running} logHref={filePage(`${job.project}/logs.jsonl`)} durationMs={job.finishedAt ? Date.parse(job.finishedAt) - Date.parse(job.startedAt) : undefined} />
      <footer className="export-foot"><time className="muted" dateTime={job.startedAt}>Started {formatTime(job.startedAt)}</time></footer>
    </section>
  );
}
