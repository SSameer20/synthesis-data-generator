"use client";

import { useEffect, useState } from "react";
import { getLogs, type LogEntry } from "@/lib/api";
import { FileHeader } from "./file-header";

const formatValue = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value, null, 2));

export function LogPreview({ path }: { path: string }) {
  const [entries, setEntries] = useState<LogEntry[] | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    getLogs(path, abort.signal).then(
      (loaded) => {
        setEntries(loaded);
        setError("");
      },
      (e) => {
        if (!abort.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => abort.abort();
  }, [path, reload]);

  const tokens = entries?.reduce((sum, e) => sum + Number(e.data.inputTokens ?? 0) + Number(e.data.outputTokens ?? 0), 0) ?? 0;

  return (
    <section>
      <FileHeader
        path={path}
        detail={entries ? `${entries.length.toLocaleString("en")} entries, ${tokens.toLocaleString("en")} tokens used` : "Loading"}
      />
      <p><button className="text-button" onClick={() => setReload(reload + 1)}>Refresh log</button></p>
      {error && <p className="notice error">{error}</p>}
      <ol className="log">
        {entries?.map((entry, i) => (
          <li key={i}>
            {entry.event === "Run started" && <h2>{new Date(entry.time).toLocaleString()}</h2>}
            <details>
              <summary>
                <time className="muted" dateTime={entry.time}>{new Date(entry.time).toLocaleTimeString()}</time>
                <span className="muted">{entry.agent}</span>
                <span className={/failed|rejected/i.test(entry.event) ? "error-text" : ""}>{entry.event}</span>
                <span className="muted log-note">
                  {entry.data.durationMs !== undefined && `${(Number(entry.data.durationMs) / 1000).toFixed(1)} s`}
                </span>
              </summary>
              <dl>
                {Object.entries(entry.data).map(([key, value]) => (
                  <div key={key}><dt>{key}</dt><dd>{formatValue(value)}</dd></div>
                ))}
                <div><dt>runId</dt><dd>{entry.runId}</dd></div>
              </dl>
            </details>
          </li>
        ))}
      </ol>
    </section>
  );
}
