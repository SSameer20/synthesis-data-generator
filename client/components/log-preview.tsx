"use client";

import { Fragment, useEffect, useState } from "react";
import { errorMessage, getLogs, type LogEntry, type LogPage } from "@/lib/api";
import { formatDuration } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { FileHeader } from "./file-header";
import { Icon } from "./icons";
import { Pager } from "./pager";

const LABELS: Record<string, string> = {
  durationMs: "Duration",
  inputTokens: "Input tokens",
  outputTokens: "Output tokens",
  cachedTokens: "Cached tokens",
  reasoningTokens: "Reasoning tokens",
};
const label = (key: string) => LABELS[key] ?? key[0].toUpperCase() + key.slice(1);

const formatDate = (time: string) =>
  new Date(time).toLocaleString("en", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });

const number = (value: unknown) => (value === undefined ? "—" : Number(value).toLocaleString("en"));

function badgeColor({ event, data }: LogEntry): string {
  if (data.error || /failed|rejected/i.test(event.replace(/\b0 failed\b/i, ""))) return "red";
  if (/sent back|clarification|waiting/i.test(event)) return "amber";
  if (event === "LLM call") return "accent";
  return data.tool || event === "Run finished" ? "green" : "grey";
}

/** LLM replies are stored as JSON text; indent them for reading. Cut-off ones stay as they are. */
function formatBlock(value: unknown): string {
  if (typeof value !== "string") return JSON.stringify(value, null, 2);
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

const isShort = (value: unknown) => value === null || typeof value !== "object" && String(value).length <= 60 && !String(value).startsWith("{");

export function LogPreview({ path }: { path: string }) {
  const { tr, msg } = useI18n();
  const [log, setLog] = useState<LogPage | null>(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  // By position in the file, which stays the same when lines are added.
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());

  useEffect(() => {
    const abort = new AbortController();
    getLogs(path, page, abort.signal).then(
      (loaded) => {
        setLog(loaded);
        setError("");
      },
      (e) => {
        if (!abort.signal.aborted) setError(errorMessage(e));
      },
    );
    return () => abort.abort();
  }, [path, page, reload]);

  function toggle(index: number) {
    const next = new Set(open);
    if (!next.delete(index)) next.add(index);
    setOpen(next);
  }

  const detail = tr("{entries} entries, {input} input tokens, {output} output tokens. Newest first.", { entries: number(log?.totalRows), input: number(log?.inputTokens), output: number(log?.outputTokens) });

  return (
    <section className="file-view">
      <FileHeader path={path} detail={log ? detail : error ? "" : tr("Loading")}>
        <button className="button" onClick={() => setReload(reload + 1)}>{tr("Refresh")}</button>
      </FileHeader>
      {error && <p className="notice error">{msg(error)}</p>}
      {log && (
        <>
        <div className="table-wrap" key={log.page} tabIndex={0} dir="ltr" lang="en" aria-label={tr("Log entries")}>
          <table className="log">
            <thead>
              <tr><th /><th>Date &amp; time</th><th>Event</th><th>Agent</th><th>Tool or model</th><th className="number">Input tokens</th><th className="number">Output tokens</th><th className="number">Duration</th></tr>
            </thead>
            <tbody>
              {log.entries.map((entry) => (
                <Fragment key={entry.position}>
                  <tr className="log-row" onClick={() => toggle(entry.position)}>
                    <td><button className="icon-button" aria-label={`Details of ${entry.event}`} aria-expanded={open.has(entry.position)}><Icon name="chevron" className="chevron" /></button></td>
                    <td>{entry.time ? formatDate(entry.time) : "—"}</td>
                    <td><span className={`badge ${badgeColor(entry)}`}>{entry.event}</span></td>
                    <td>{entry.agent}</td>
                    <td>{String(entry.data.tool ?? entry.data.model ?? "—")}</td>
                    <td className="number">{number(entry.data.inputTokens)}</td>
                    <td className="number">{number(entry.data.outputTokens)}</td>
                    <td className="number">{entry.data.durationMs === undefined ? "—" : formatDuration(Number(entry.data.durationMs))}</td>
                  </tr>
                  {open.has(entry.position) && <tr className="log-details"><td colSpan={8}><Details entry={entry} /></td></tr>}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
        {log.totalRows > log.pageSize && <Pager page={page} pageSize={log.pageSize} count={log.entries.length} totalRows={log.totalRows} onPage={setPage} />}
        </>
      )}
    </section>
  );
}

function Details({ entry }: { entry: LogEntry }) {
  const { params, ...data } = entry.data;
  const all = Object.entries(data);
  const fields: [string, unknown][] = [
    ["Timestamp", entry.time],
    ["Run ID", entry.runId || "—"],
    ["Agent", entry.agent],
    ...all.filter(([, v]) => isShort(v)).map(([k, v]): [string, unknown] => [label(k), k === "durationMs" ? formatDuration(Number(v)) : v ?? "—"]),
  ];
  const blocks = [...(params ? [["parameters", params] as const] : []), ...all.filter(([, v]) => !isShort(v))];
  return (
    <div className="details-card">
      <dl>{fields.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{String(value)}</dd></div>)}</dl>
      {blocks.map(([key, value]) => <div key={key}><h3>{label(key)}</h3><pre tabIndex={0}>{formatBlock(value)}</pre></div>)}
    </div>
  );
}
