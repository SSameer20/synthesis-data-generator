"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { errorMessage, filePage, getExport, projectPage, renameExport, reportUrl, startExport, type ExportJob, type ExportTable } from "@/lib/api";
import { formatDuration, formatTime } from "@/lib/format";
import { BackLink } from "./back-link";
import { ActivityList } from "./activity-list";
import { BatchTable } from "./batch-table";
import { CapacityCard } from "./capacity-card";
import { useRouter } from "next/navigation";
import { useShell } from "./app-shell";
import { Icon } from "./icons";
import { InlineCode, KeyNames } from "./inline-code";
import { RenameDialog } from "./rename-dialog";

const POLL_MS = 1000;

const STEPS: Record<string, string> = {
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

const STATUS: Record<ExportJob["status"], { label: string; badge: string }> = {
  running: { label: "Running", badge: "violet" },
  done: { label: "Done", badge: "green" },
  partial: { label: "Done with issues", badge: "amber" },
  failed: { label: "Failed", badge: "red" },
};

const TABLE_STATUS: Record<ExportTable["status"], { label: string; badge: string }> = {
  waiting: { label: "Waiting", badge: "grey" },
  loading: { label: "Loading", badge: "violet" },
  loaded: { label: "Loaded", badge: "violet" },
  checked: { label: "Matches", badge: "green" },
  mismatch: { label: "Mismatch", badge: "amber" },
  failed: { label: "Failed", badge: "red" },
};

const STEP_LABELS: Record<string, string> = {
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

const ACTIONS = { create: "Created", keep: "Kept", empty: "Emptied", recreate: "Recreated" };

export function ExportView({ id }: { id: string }) {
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

  if (!job) return <section className="page export">{error ? <p className="notice error">{error}</p> : <p className="muted">Loading…</p>}</section>;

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
      <BackLink href="/jobs" label="Jobs" />
      <header className="export-head">
        <div>
          <p className="crumbs">ETL export</p>
          <h1>
            {job.name}
            <button className="icon-button inline-rename" aria-label={`Rename ${job.name}`} title="Rename" onClick={() => setRenaming(true)}><Icon name="pen" /></button>
          </h1>
          <p className="muted">
            <Link href={projectPage(job.project, job.version)}>{job.project} / {job.version}</Link>
            <span aria-hidden="true"> → </span>
            <Icon name="database" /> {job.target.label}
          </p>
        </div>
        <div className="head-actions">
          <span className={`badge big ${STATUS[job.status].badge}`}>{STATUS[job.status].label}</span>
          {!running && <a className="button with-icon" href={reportUrl(job.id)} download><Icon name="report" />Download report</a>}
          {!running && <button className="button" disabled={restarting} onClick={() => void again()}>Export again</button>}
        </div>
      </header>

      <div aria-live="polite">
        {running && <p className="working"><span className="spinner" />{(job.step && STEPS[job.step]) || "Starting"}</p>}
        {job.error && (
          <div className="failure">
            <strong>Why it failed</strong>
            <p><InlineCode text={job.error} /></p>
          </div>
        )}
        {error && <p className="notice error">{error}</p>}
      </div>

      <dl className="stat-cards">
        <div><dt>Total time</dt><dd>{durationMs !== undefined ? formatDuration(durationMs) : running ? "Running" : "–"}</dd></div>
        <div><dt>Rows in target</dt><dd>{(running ? loaded : inTarget).toLocaleString("en")}<span className="muted"> / {total.toLocaleString("en")}</span></dd></div>
        <div><dt>Batches</dt><dd>{job.batches.filter((b) => b.status !== "split").length}<span className="muted">{failedBatches ? ` · ${failedBatches} failed` : retried ? ` · ${retried} retried` : ""}</span></dd></div>
        <div><dt>Avg batch time</dt><dd>{averageBatch !== undefined ? formatDuration(averageBatch) : "–"}</dd></div>
      </dl>

      {job.capacity && <CapacityCard capacity={job.capacity} />}

      {total > 0 && running && (
        <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={Math.min(loaded, total)} aria-label="Rows loaded">
          <span style={{ width: `${Math.min(100, (loaded / total) * 100)}%` }} />
        </div>
      )}

      {job.tables.length > 0 && (
        <section className="export-section">
          <h2>Tables</h2>
          <table className="export-tables">
            <thead>
              <tr><th>Table</th><th>Schema</th><th className="num">Source rows</th><th className="num">Loaded</th><th className="num">In target</th><th>Check</th></tr>
            </thead>
            <tbody>
              {job.tables.map((t) => (
                <tr key={t.name}>
                  <td><Link href={filePage(`${job.project}/${job.version}/${t.name}.csv`)}>{t.name}</Link></td>
                  <td className="muted">{t.action ? ACTIONS[t.action] : "–"}</td>
                  <td className="num">{t.sourceRows.toLocaleString("en")}{t.validRows < t.sourceRows && <span className="muted"> ({(t.sourceRows - t.validRows).toLocaleString("en")} left out)</span>}</td>
                  <td className="num">{t.loadedRows.toLocaleString("en")}</td>
                  <td className="num">{t.targetRows?.toLocaleString("en") ?? "–"}</td>
                  <td><span className={`badge ${TABLE_STATUS[t.status].badge}`}>{TABLE_STATUS[t.status].label}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {(checks.length > 0 || job.issues.length > 0) && (
        <section className="export-section">
          <h2>Quality</h2>
          <ul className="check-list">
            {checks.map((c, i) => (
              <li key={i} className={c.error ? "bad" : ""}>
                <span className="check-name">{c.tool === "check_source" ? "Source check" : c.tool === "quality_check" ? "Source vs target" : "Foreign keys"}</span>
                <span><InlineCode text={c.error ?? c.event} /></span>
                <span className="muted">{c.durationMs !== undefined && formatDuration(c.durationMs)}</span>
              </li>
            ))}
          </ul>
          {job.issues.length > 0 ? (
            <div className="export-issues">
              <h3>Issues</h3>
              <ul>{job.issues.map((issue, i) => <li key={i}><InlineCode text={issue} /></li>)}</ul>
            </div>
          ) : !running && job.status === "done" && <p className="all-good">Every table matches the source{leftOut ? `; ${leftOut.toLocaleString("en")} invalid source rows were left out` : ""}.</p>}
        </section>
      )}

      {steps.length > 0 && (
        <section className="export-section">
          <h2>Timeline</h2>
          <ol className="timeline">
            {steps.map((a, i) => (
              <li key={i} className={a.error ? "bad" : ""}>
                <span className={`timeline-dot ${a.agent === "sql" ? "sql" : ""}`} />
                <span className="timeline-step">{STEP_LABELS[a.tool!] ?? a.tool}<span className="muted"> · {a.agent === "sql" ? "SQL agent" : "ETL agent"}</span></span>
                <span className="timeline-result"><InlineCode text={a.error ?? a.event} /></span>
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
            <h2>Batches</h2>
            <span className="muted">{job.batches.length} batches{failedBatches ? `, ${failedBatches} failed` : ""}{retried ? `, ${retried} retried` : ""}{averageBatch !== undefined ? `, ${formatDuration(averageBatch)} average` : ""}</span>
          </summary>
          <BatchTable batches={job.batches} />
        </details>
      )}

      <ActivityList activity={job.activity} logHref={filePage(`${job.project}/logs.jsonl`)} durationMs={durationMs} />

      {renaming && (
        <RenameDialog
          kind="job"
          current={job.name}
          validate={(n) => (n.length > 60 ? "Use up to 60 characters." : undefined)}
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
        <time className="muted" dateTime={job.startedAt}>Started {formatTime(job.startedAt)}{job.finishedAt && `, finished ${formatTime(job.finishedAt)}`}</time>
      </footer>
    </section>
    </KeyNames>
  );
}
