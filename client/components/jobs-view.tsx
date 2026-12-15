"use client";

import { useCallback, useEffect, useState } from "react";
import { errorMessage, getJobs, reportUrl, type ExportSummary } from "@/lib/api";
import { Icon } from "./icons";
import { formatDuration } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { Text } from "@/lib/translate";
import { Link } from "@/lib/navigation";

const POLL_MS = 2000;

const STATUS: Record<ExportSummary["status"], { label: Text; badge: string }> = {
  running: { label: "Running", badge: "violet" },
  done: { label: "Done", badge: "green" },
  partial: { label: "With issues", badge: "amber" },
  failed: { label: "Failed", badge: "red" },
};

type Filter = "all" | "running" | "problems";
const LABELS: Record<Filter, Text> = { all: "All", running: "Running", problems: "Failed or with issues" };
const matches = (f: Filter, j: ExportSummary) => f === "all" || (f === "running" ? j.status === "running" : j.status === "failed" || j.status === "partial");

/** Every ETL export in one place. Each links to its batches and agent steps. */
export function JobsView() {
  const { language, tr, msg, time } = useI18n();
  const [jobs, setJobs] = useState<ExportSummary[] | null>(null);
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

  const running = jobs?.some((j) => j.status === "running") ?? false;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [running, load]);

  const all = jobs ?? [];
  const shown = all.filter((j) => matches(filter, j));

  return (
    <section className="page export jobs">
      <header className="export-head">
        <div>
          <h1>{tr("Jobs")}</h1>
          <p className="muted">{tr("Every ETL export, with its batches, retries, quality checks and agent steps. Type @ and a job name in a chat to ask about it.")}</p>
        </div>
      </header>
      {error && <p className="notice error">{msg(error)}</p>}
      <div className="filter" role="group" aria-label={tr("Show")}>
        {(Object.keys(LABELS) as Filter[]).map((f) => (
          <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>{tr(LABELS[f])} {all.filter((j) => matches(f, j)).length}</button>
        ))}
      </div>
      <div className="table-scroll" tabIndex={0} role="region" aria-label={tr("Exports")}>
      <table className="export-tables jobs-table">
        <thead>
          <tr><th>{tr("Export")}</th><th>{tr("Target")}</th><th>{tr("Status")}</th><th className="num">{tr("Rows")}</th><th>{tr("Batches")}</th><th>{tr("Started")}</th><th className="num">{tr("Took")}</th><th><span className="sr-only">{tr("Report")}</span></th></tr>
        </thead>
        <tbody>
          {shown.map((j) => (
            <tr key={j.id}>
              <td><Link className="job-link" href={`/exports/${j.id}`}>{j.name}</Link>
                {j.name !== `${j.project} ${j.version}` && <span className="muted job-sub">{j.project} {j.version}</span>}</td>
              <td><span className="muted ellipsis job-target" title={j.target.label}>{j.target.database}</span></td>
              <td>
                <span className={`badge ${STATUS[j.status].badge}`}>{tr(STATUS[j.status].label)}</span>
                {j.status === "running" && j.step && <span className="muted job-step"><span className="spinner inline" /> {msg(j.step.replaceAll("_", " "))}</span>}
              </td>
              <td className="num" dir="ltr">{j.totalRows ? `${j.rows.toLocaleString("en")} / ${j.totalRows.toLocaleString("en")}` : "–"}</td>
              <td className="muted">
                {j.batchCount ? [j.batchCount, j.retriedBatches && tr("{n} retried", { n: j.retriedBatches }), j.failedBatches && tr("{n} failed", { n: j.failedBatches })].filter(Boolean).join(language === "ar" ? "، " : ", ") : "–"}
              </td>
              <td className="muted">{time(j.startedAt)}</td>
              <td className="num muted">{j.finishedAt ? formatDuration(Date.parse(j.finishedAt) - Date.parse(j.startedAt)) : ""}</td>
              <td>
                {j.status !== "running" && (
                  <a className="button small with-icon" href={reportUrl(j.id)} download title={tr("Download the PDF report")}><Icon name="report" />{tr("Report")}</a>
                )}
              </td>
            </tr>
          ))}
          {jobs && !shown.length && <tr><td colSpan={8} className="muted">{tr(filter === "all" ? "No exports yet. Use the export button on a project or version in the sidebar." : "No exports match this filter.")}</td></tr>}
        </tbody>
      </table>
      </div>
    </section>
  );
}
