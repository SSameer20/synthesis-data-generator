"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { errorMessage, getJobs, type Jobs, type Status } from "@/lib/api";
import { formatDuration, formatTime } from "@/lib/format";

const POLL_MS = 2000;

const STATUS: Record<Status, { label: string; badge: string }> = {
  running: { label: "Running", badge: "violet" },
  needs_input: { label: "Waiting", badge: "grey" },
  replied: { label: "Done", badge: "green" },
  done: { label: "Done", badge: "green" },
  partial: { label: "With issues", badge: "amber" },
  rejected: { label: "Blocked", badge: "red" },
  failed: { label: "Failed", badge: "red" },
};

const STEPS: Record<string, string> = { guardrail: "Checking", intake: "Understanding", research: "Designing schema", generate: "Generating" };

type Filter = "all" | "generate" | "export" | "running" | "problems";

interface Row {
  id: string;
  kind: "generate" | "export";
  href: string;
  title: string;
  detail: string;
  status: Status;
  step?: string;
  rows: string;
  batches: string;
  startedAt: string;
  finishedAt?: string;
}

function rowsOf(jobs: Jobs): Row[] {
  return [
    ...jobs.generations.map((g): Row => ({
      id: g.id, kind: "generate", href: `/jobs/${g.id}`,
      title: g.version ? `${g.project} ${g.version}` : g.project,
      detail: g.title,
      status: g.status,
      step: g.status === "running" ? STEPS[g.step] : undefined,
      rows: g.rows.toLocaleString("en"),
      batches: g.batches ? `${g.batches}${g.failedBatches ? `, ${g.failedBatches} failed` : ""}` : "–",
      startedAt: g.startedAt, finishedAt: g.finishedAt,
    })),
    ...jobs.exports.map((e): Row => ({
      id: e.id, kind: "export", href: `/exports/${e.id}`,
      title: `${e.project} ${e.version}`,
      detail: `→ ${e.target.label}`,
      status: e.status,
      step: e.status === "running" ? e.step?.replaceAll("_", " ") : undefined,
      rows: `${e.rows.toLocaleString("en")} / ${e.totalRows.toLocaleString("en")}`,
      batches: e.batchCount ? `${e.batchCount}${e.retriedBatches ? `, ${e.retriedBatches} retried` : ""}${e.failedBatches ? `, ${e.failedBatches} failed` : ""}` : "–",
      startedAt: e.startedAt, finishedAt: e.finishedAt,
    })),
  ].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** All data generation runs and exports in one place. */
export function JobsView() {
  const [jobs, setJobs] = useState<Jobs | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<Filter>("all");

  const load = useCallback(async () => {
    try {
      setJobs(await getJobs());
      setError("");
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = jobs ? rowsOf(jobs) : [];
  const running = rows.some((r) => r.status === "running");
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [running, load]);

  const shown = rows.filter((r) =>
    filter === "all" ? true
      : filter === "running" ? r.status === "running"
      : filter === "problems" ? ["failed", "partial", "rejected"].includes(r.status)
      : r.kind === filter,
  );
  const count = (f: Filter) => rows.filter((r) => (f === "running" ? r.status === "running" : f === "problems" ? ["failed", "partial", "rejected"].includes(r.status) : f === "all" || r.kind === f)).length;
  const LABELS: Record<Filter, string> = { all: "All", generate: "Generation", export: "ETL export", running: "Running", problems: "Failed or partial" };

  return (
    <section className="page export jobs">
      <header className="export-head">
        <div>
          <h1>Jobs</h1>
          <p className="muted">Every data generation and export, with its batches, retries and agent steps.</p>
        </div>
      </header>
      {error && <p className="notice error">{error}</p>}
      <div className="filter" role="group" aria-label="Show">
        {(Object.keys(LABELS) as Filter[]).map((f) => (
          <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>{LABELS[f]} {count(f)}</button>
        ))}
      </div>
      <table className="export-tables jobs-table">
        <thead>
          <tr><th>Type</th><th>Job</th><th>Status</th><th className="num">Rows</th><th>Batches</th><th>Started</th><th className="num">Took</th></tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.id}>
              <td><span className={`badge ${r.kind === "export" ? "amber" : "violet"}`}>{r.kind === "export" ? "ETL" : "Generate"}</span></td>
              <td className="job-cell">
                <Link href={r.href}>{r.title}</Link>
                <span className="muted ellipsis" title={r.detail}>{r.detail}</span>
              </td>
              <td>
                <span className={`badge ${STATUS[r.status].badge}`}>{STATUS[r.status].label}</span>
                {r.step && <span className="muted job-step"><span className="spinner inline" /> {r.step}</span>}
              </td>
              <td className="num">{r.rows}</td>
              <td className="muted">{r.batches}</td>
              <td className="muted">{formatTime(r.startedAt)}</td>
              <td className="num muted">{r.finishedAt ? formatDuration(Date.parse(r.finishedAt) - Date.parse(r.startedAt)) : ""}</td>
            </tr>
          ))}
          {jobs && !shown.length && <tr><td colSpan={7} className="muted">No jobs here yet.</td></tr>}
        </tbody>
      </table>
    </section>
  );
}
