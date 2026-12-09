"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { errorMessage, filePage, getExport, renameExport, startExport, type ExportJob, type ExportTable } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { ActivityList } from "./activity-list";
import { BatchTable } from "./batch-table";
import { useRouter } from "next/navigation";
import { useShell } from "./app-shell";
import { Icon } from "./icons";
import { RenameDialog } from "./rename-dialog";

const POLL_MS = 1000;

const STEPS: Record<string, string> = {
  inspect_target: "SQL agent is inspecting the target",
  plan_schema: "SQL agent is planning the schema",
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

  return (
    <section className="page export">
      <header className="export-head">
        <div>
          <p className="crumbs"><Link href="/jobs">Jobs</Link> / Export</p>
          <h1>
            {job.name}
            <button className="icon-button inline-rename" aria-label={`Rename ${job.name}`} title="Rename" onClick={() => setRenaming(true)}><Icon name="pen" /></button>
          </h1>
          <p className="muted">{job.project} / {job.version}</p>
          <p className="muted"><Icon name="database" /> <code>{job.target.label}</code></p>
        </div>
        <span className={`badge ${STATUS[job.status].badge}`}>{STATUS[job.status].label}</span>
      </header>

      <div aria-live="polite">
        {running && <p className="working"><span className="spinner" />{(job.step && STEPS[job.step]) || "Starting"}</p>}
        {job.error && <p className="notice error">{job.error}</p>}
        {error && <p className="notice error">{error}</p>}
      </div>

      {total > 0 && (
        <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={Math.min(loaded, total)} aria-label="Rows loaded">
          <span style={{ width: `${Math.min(100, (loaded / total) * 100)}%` }} />
        </div>
      )}

      {job.tables.length > 0 && (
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
      )}

      {job.issues.length > 0 && (
        <div className="export-issues">
          <h2>Issues</h2>
          <ul>{job.issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul>
        </div>
      )}

      <BatchTable batches={job.batches} />

      <ActivityList activity={job.activity} open={running} logHref={filePage(`${job.project}/logs.jsonl`)} durationMs={job.finishedAt ? Date.parse(job.finishedAt) - Date.parse(job.startedAt) : undefined} />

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
        <time className="muted" dateTime={job.startedAt}>Started {formatTime(job.startedAt)}</time>
        {!running && <button className="button" disabled={restarting} onClick={() => void again()}>Export again</button>}
      </footer>
    </section>
  );
}
