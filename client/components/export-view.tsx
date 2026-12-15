"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { errorMessage, filePage, getExport, projectPage, renameExport, reportUrl, startExport, type ExportJob, type ExportTable } from "@/lib/api";
import { formatDuration } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { Text } from "@/lib/translate";
import { BackLink } from "./back-link";
import { ActivityList } from "./activity-list";
import { BatchTable } from "./batch-table";
import { CapacityCard } from "./capacity-card";
import { useShell } from "./app-shell";
import { Icon } from "./icons";
import { InlineCode, KeyNames } from "./inline-code";
import { RenameDialog } from "./rename-dialog";

const POLL_MS = 1000;

const STEPS: Record<string, Text> = {
  inspect_target: "SQL agent is inspecting the target",
  plan_schema: "SQL agent is planning the schema",
  check_capacity: "SQL agent is checking storage capacity",
  apply_schema: "SQL agent is creating tables",
  check_source: "Checking the source files",
  queue_batches: "Queueing batches",
  run_queue: "Loading batches",
  retry_failed: "Retrying failed batches",
  quality_check: "Comparing source and target",
  load_missing: "Loading missing rows",
  add_relationships: "SQL agent is adding foreign keys",
};

const STATUS: Record<ExportJob["status"], { label: Text; badge: string }> = {
  running: { label: "Running", badge: "blue" },
  done: { label: "Done", badge: "green" },
  partial: { label: "Done with issues", badge: "amber" },
  failed: { label: "Failed", badge: "red" },
};

const TABLE_STATUS: Record<ExportTable["status"], { label: Text; badge: string }> = {
  waiting: { label: "Waiting", badge: "grey" },
  loading: { label: "Loading", badge: "blue" },
  loaded: { label: "Loaded", badge: "accent" },
  checked: { label: "Matches", badge: "green" },
  mismatch: { label: "Mismatch", badge: "amber" },
  failed: { label: "Failed", badge: "red" },
};

const STEP_LABELS: Record<string, Text> = {
  start_export: "Started",
  ensure_database: "Ensure database",
  inspect_target: "Inspect target",
  plan_schema: "Plan schema",
  check_capacity: "Check capacity",
  apply_schema: "Create schema",
  check_source: "Check source",
  queue_batches: "Queue batches",
  run_queue: "Load batches",
  retry_failed: "Retry failed",
  quality_check: "Quality check",
  load_missing: "Load missing rows",
  add_relationships: "Add foreign keys",
};

const ACTIONS = { create: "Created", keep: "Kept", empty: "Emptied", recreate: "Recreated" } as const;

export function ExportView({ id }: { id: string }) {
  const { language, tr, msg, time } = useI18n();
  const comma = language === "ar" ? "، " : ", ";
  const router = useRouter();
  const [job, setJob] = useState<ExportJob | null>(null);
  const [error, setError] = useState("");
  const [restarting, setRestarting] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const { refresh, renames } = useShell();

  const load = useCallback(async () => {
    try {
      setJob(await getExport(id));
      setError("");
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load, renames]);

  const running = job?.status === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [running, load]);

  async function again() {
    if (!job) return;
    setRestarting(true);
    try {
      const next = await startExport(job.project, job.version);
      router.push(`/exports/${next.id}`);
    } catch (e) {
      setError(errorMessage(e));
      setRestarting(false);
    }
  }

  if (!job) return <section className="page export">{error ? <p className="notice error">{msg(error)}</p> : <p className="muted">{tr("Loading…")}</p>}</section>;

  const loaded = job.tables.reduce((n, t) => n + t.loadedRows, 0);
  const total = job.tables.reduce((n, t) => n + t.validRows, 0);
  const inTarget = job.tables.reduce((n, t) => n + (t.targetRows ?? 0), 0);
  const leftOut = job.tables.reduce((n, t) => n + t.sourceRows - t.validRows, 0);
  const durationMs = job.finishedAt ? Date.parse(job.finishedAt) - Date.parse(job.startedAt) : undefined;
  const timed = job.batches.filter((b) => b.status === "done" && b.durationMs !== undefined);
  const averageBatch = timed.length ? timed.reduce((n, b) => n + b.durationMs!, 0) / timed.length : undefined;
  const failedBatches = job.batches.filter((b) => b.status === "failed").length;
  const retried = job.batches.filter((b) => b.attempts > 1 || b.parent).length;
  const steps = job.activity.filter((a) => a.tool && a.tool !== "insert_batch");
  const checks = job.activity.filter((a) => a.tool === "check_source" || a.tool === "quality_check" || a.tool === "add_relationships");

  return (
    <KeyNames names={[job.project, job.name, job.target.database, ...job.tables.map((t) => t.name)]}>
    <section className="page export">
      <BackLink href="/jobs" label={tr("Jobs")} />
      <header className="export-head">
        <div>
          <p className="crumbs">{tr("ETL export")}</p>
          <h1>
            {job.name}
            <button className="icon-button inline-rename" aria-label={tr("Rename {name}", { name: job.name })} title={tr("Rename")} onClick={() => setRenaming(true)}><Icon name="pen" /></button>
          </h1>
          <p className="muted">
            <Link href={projectPage(job.project, job.version)}>{job.project} / {job.version}</Link>
            <span aria-hidden="true"> → </span>
            <Icon name="database" /> {job.target.label}
          </p>
        </div>
        <div className="head-actions">
          <span className={`badge big ${STATUS[job.status].badge}`}>{tr(STATUS[job.status].label)}</span>
          {!running && <a className="button with-icon" href={reportUrl(job.id)} download><Icon name="report" />{tr("Download report")}</a>}
          {!running && <button className="button" disabled={restarting} onClick={() => void again()}>{tr("Export again")}</button>}
        </div>
      </header>

      <div aria-live="polite">
        {running && <p className="working"><span className="spinner" />{tr((job.step && STEPS[job.step]) || "Starting")}</p>}
        {job.error && (
          <div className="failure">
            <strong>{tr("Why it failed")}</strong>
            <p dir="auto"><InlineCode text={job.error} /></p>
          </div>
        )}
        {error && <p className="notice error">{msg(error)}</p>}
      </div>

      <dl className="stat-cards">
        <div><dt>{tr("Total time")}</dt><dd>{durationMs !== undefined ? <bdi>{formatDuration(durationMs)}</bdi> : running ? tr("Running") : "–"}</dd></div>
        <div><dt>{tr("Rows in target")}</dt><dd><bdi dir="ltr">{(running ? loaded : inTarget).toLocaleString("en")}<span className="muted"> / {total.toLocaleString("en")}</span></bdi></dd></div>
        <div><dt>{tr("Batches")}</dt><dd>{job.batches.filter((b) => b.status !== "split").length}<span className="muted">{failedBatches ? ` · ${tr("{n} failed", { n: failedBatches })}` : retried ? ` · ${tr("{n} retried", { n: retried })}` : ""}</span></dd></div>
        <div><dt>{tr("Avg batch time")}</dt><dd>{averageBatch !== undefined ? <bdi>{formatDuration(averageBatch)}</bdi> : "–"}</dd></div>
      </dl>

      {job.capacity && <CapacityCard capacity={job.capacity} />}

      {total > 0 && running && (
        <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={Math.min(loaded, total)} aria-label={tr("Rows loaded")}>
          <span style={{ width: `${Math.min(100, (loaded / total) * 100)}%` }} />
        </div>
      )}

      {job.tables.length > 0 && (
        <section className="export-section">
          <h2>{tr("Tables")}</h2>
          <div className="table-scroll" tabIndex={0} role="region" aria-label={tr("Tables")}>
          <table className="export-tables">
            <thead>
              <tr><th>{tr("Table")}</th><th>{tr("Schema")}</th><th className="num">{tr("Source rows")}</th><th className="num">{tr("Loaded")}</th><th className="num">{tr("In target")}</th><th>{tr("Check")}</th></tr>
            </thead>
            <tbody>
              {job.tables.map((t) => (
                <tr key={t.name}>
                  <td><Link href={filePage(`${job.project}/${job.version}/${t.name}.csv`)}>{t.name}</Link></td>
                  <td className="muted">{t.action ? tr(ACTIONS[t.action]) : "–"}</td>
                  <td className="num">{t.sourceRows.toLocaleString("en")}{t.validRows < t.sourceRows && <span className="muted"> {tr("({n} left out)", { n: (t.sourceRows - t.validRows).toLocaleString("en") })}</span>}</td>
                  <td className="num">{t.loadedRows.toLocaleString("en")}</td>
                  <td className="num">{t.targetRows?.toLocaleString("en") ?? "–"}</td>
                  <td><span className={`badge ${TABLE_STATUS[t.status].badge}`}>{tr(TABLE_STATUS[t.status].label)}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </section>
      )}

      {(checks.length > 0 || job.issues.length > 0) && (
        <section className="export-section">
          <h2>{tr("Quality")}</h2>
          <ul className="check-list">
            {checks.map((c, i) => (
              <li key={i} className={c.error ? "bad" : ""}>
                <span className="check-name">{tr(c.tool === "check_source" ? "Source check" : c.tool === "quality_check" ? "Source vs target" : "Foreign keys")}</span>
                <span dir="auto"><InlineCode text={c.error ?? c.event} /></span>
                <span className="muted">{c.durationMs !== undefined && formatDuration(c.durationMs)}</span>
              </li>
            ))}
          </ul>
          {job.issues.length > 0 ? (
            <div className="export-issues">
              <h3>{tr("Issues")}</h3>
              <ul>{job.issues.map((issue, i) => <li key={i}><bdi><InlineCode text={issue} /></bdi></li>)}</ul>
            </div>
          ) : !running && job.status === "done" && <p className="all-good">{leftOut ? tr("Every table matches the source; {n} invalid source rows were left out.", { n: leftOut.toLocaleString("en") }) : tr("Every table matches the source.")}</p>}
        </section>
      )}

      {steps.length > 0 && (
        <section className="export-section">
          <h2>{tr("Timeline")}</h2>
          <ol className="timeline">
            {steps.map((a, i) => (
              <li key={i} className={a.error ? "bad" : ""}>
                <span className={`timeline-dot ${a.agent === "sql" ? "sql" : ""}`} />
                <span className="timeline-step">{STEP_LABELS[a.tool!] ? tr(STEP_LABELS[a.tool!]) : a.tool}<span className="muted"> · {tr(a.agent === "sql" ? "SQL agent" : "ETL agent")}</span></span>
                <span className="timeline-result" dir="auto"><InlineCode text={a.error ?? a.event} /></span>
                <span className="muted timeline-time">{a.durationMs !== undefined ? formatDuration(a.durationMs) : ""}</span>
              </li>
            ))}
          </ol>
        </section>
      )}

      {job.batches.length > 0 && (
        <details className="export-section collapsible">
          <summary>
            <Icon name="chevron" className="chevron" />
            <h2>{tr("Batches")}</h2>
            <span className="muted">{[tr("{n} batches", { n: job.batches.length }), failedBatches && tr("{n} failed", { n: failedBatches }), retried && tr("{n} retried", { n: retried }), averageBatch !== undefined && tr("{time} average", { time: formatDuration(averageBatch) })].filter(Boolean).join(comma)}</span>
          </summary>
          <BatchTable batches={job.batches} />
        </details>
      )}

      <ActivityList activity={job.activity} logHref={filePage(`${job.project}/logs.jsonl`)} durationMs={durationMs} />

      {renaming && (
        <RenameDialog
          kind="job"
          current={job.name}
          validate={(n) => (n.length > 60 ? tr("Use up to {n} characters.", { n: 60 }) : undefined)}
          onSave={async (n) => {
            await renameExport(job.id, n);
            setRenaming(false);
            await load();
            void refresh();
          }}
          onClose={() => setRenaming(false)}
        />
      )}

      <footer className="export-foot">
        <time className="muted" dateTime={job.startedAt}>{tr("Started {time}", { time: time(job.startedAt) })}{job.finishedAt && `${comma}${tr("finished {time}", { time: time(job.finishedAt) })}`}</time>
      </footer>
    </section>
    </KeyNames>
  );
}
