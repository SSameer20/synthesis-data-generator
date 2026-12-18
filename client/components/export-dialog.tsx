"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { errorMessage, getCapacity, getTargets, setTarget, startExport, toDatabaseName, type CapacityCheck, type TargetInput, type Targets } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { CapacityCard } from "./capacity-card";
import { Icon } from "./icons";

interface Props {
  project: string;
  /** A version folder such as "v2"; without one the latest version is exported. */
  version?: string;
  onClose: () => void;
}

const DIALECTS = { postgres: "PostgreSQL", mysql: "MySQL", sqlserver: "SQL Server", oracle: "Oracle" };

/** Picks the project's target database, then starts the ETL agent. */
export function ExportDialog({ project, version, onClose }: Props) {
  const { tr, msg, rich } = useI18n();
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [targets, setTargets] = useState<Targets | null>(null);
  const [editing, setEditing] = useState(false);
  const [mode, setMode] = useState<"paste" | "reuse">("paste");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [createDatabase, setCreateDatabase] = useState(true);
  const [connectionId, setConnectionId] = useState("");
  const [working, setWorking] = useState<"saving" | "starting" | null>(null);
  const [error, setError] = useState("");
  const [capacity, setCapacity] = useState<CapacityCheck | "checking" | { error: string } | null>(null);

  useEffect(() => {
    dialog.current?.showModal();
    getTargets()
      .then((t) => {
        setTargets(t);
        setConnectionId(t.connections.find((c) => c.exportable)?.id ?? "");
        if (!t.projects[project]) setEditing(true);
        if (!t.projects[project] && t.connections.length) setMode("reuse");
      })
      .catch((e) => setError(errorMessage(e)));
  }, [project]);

  const current = targets?.projects[project];
  const currentKey = current ? `${current.connectionId}/${current.database}` : "";

  // The SQL agent's storage check, before anything is inserted.
  useEffect(() => {
    if (!currentKey || editing) return;
    let live = true;
    setCapacity("checking");
    getCapacity(project, version).then(
      (c) => live && setCapacity(c),
      (e) => live && setCapacity({ error: errorMessage(e) }),
    );
    return () => {
      live = false;
    };
  }, [project, version, currentKey, editing]);
  const tooBig = !!capacity && typeof capacity === "object" && "ok" in capacity && !capacity.ok;
  const database = toDatabaseName(project);
  const what = version ? `${project} ${version}` : tr("the latest version of {project}", { project });

  async function save() {
    setError("");
    setWorking("saving");
    try {
      const input: TargetInput = mode === "paste" ? { name: name.trim(), url: url.trim(), createDatabase } : { connectionId };
      await setTarget(project, input);
      setTargets(await getTargets());
      setEditing(false);
      setUrl(""); // the connection string is not kept in the page
      setName("");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setWorking(null);
    }
  }

  async function start() {
    setError("");
    setWorking("starting");
    try {
      const job = await startExport(project, version);
      onClose();
      router.push(`/exports/${job.id}`);
    } catch (e) {
      setError(errorMessage(e));
      setWorking(null);
    }
  }

  return (
    <dialog ref={dialog} className="export-dialog" onClose={onClose} aria-labelledby="export-title">
      <h2 id="export-title"><Icon name="database" />{tr("Export {name}", { name: version ? `${project} / ${version}` : project })}</h2>
      <p className="confirm-message">{tr("The ETL agent creates the tables with keys and types, loads the rows in batches, retries failures and checks that the target matches the CSV files.")}</p>
      {!targets && !error && <p className="muted"><span className="spinner inline" /> {tr("Loading targets")}</p>}

      {targets && !editing && current && (
        <div className="target-card">
          <span className="badge accent">{current.dialect ? DIALECTS[current.dialect] : tr("Database")}</span>
          <strong className="target-name">{current.connectionName}</strong>
          <code>{current.database}</code>
          <button type="button" className="text-button" onClick={() => setEditing(true)}>{tr("Change")}</button>
        </div>
      )}

      {targets && editing && (
        <form
          id="target-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {targets.connections.length > 0 && (
            <div className="segmented" role="radiogroup" aria-label={tr("Target")}>
              <label><input type="radio" name="mode" checked={mode === "reuse"} onChange={() => setMode("reuse")} />{tr("Reuse a saved connection")}</label>
              <label><input type="radio" name="mode" checked={mode === "paste"} onChange={() => setMode("paste")} />{tr("Paste a connection string")}</label>
            </div>
          )}
          {mode === "paste" ? (
            <>
              <label htmlFor="connection-name">{tr("Name")}</label>
              <input id="connection-name" autoFocus maxLength={40} autoComplete="off" placeholder={tr("e.g. {example}", { example: "demo-sql-server" })} value={name} onChange={(e) => setName(e.target.value)} />
              <label htmlFor="connection-url">{tr("Connection string")}</label>
              <input
                id="connection-url"
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="sqlserver://user:password@host:1433/database"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
              <label className="check">
                <input type="checkbox" checked={createDatabase} onChange={(e) => setCreateDatabase(e.target.checked)} />
                <span>{rich("Create a new database {database} on this server", { database: <code>{database}</code> })}</span>
              </label>
              <p className="hint">{tr("SQL Server, PostgreSQL or MySQL. Saved on the server under this name; the string itself is never shown again.")}</p>
            </>
          ) : (
            <>
              <label htmlFor="connection-id">{tr("Connection")}</label>
              <select id="connection-id" value={connectionId} onChange={(e) => setConnectionId(e.target.value)}>
                {targets.connections.map((c) => (
                  <option key={c.id} value={c.id} disabled={!c.exportable}>{c.name} · {DIALECTS[c.dialect]}{!c.exportable ? ` ${tr("(capacity checks only)")}` : c.projects.length ? ` ${tr("(used by {projects})", { projects: c.projects.join(", ") })}` : ""}</option>
                ))}
              </select>
              <p className="hint">{rich("Creates the database {database} on that server for this project.", { database: <code>{database}</code> })}</p>
            </>
          )}
        </form>
      )}

      {targets && !editing && current && capacity === "checking" && <p className="muted"><span className="spinner inline" /> {tr("SQL agent is checking storage capacity")}</p>}
      {targets && !editing && current && capacity && typeof capacity === "object" && ("ok" in capacity ? <CapacityCard capacity={capacity} /> : <p className="hint">{tr("Storage check could not run: {error}", { error: msg(capacity.error) })}</p>)}
      {targets && !editing && current && <p className="hint">{rich("Exports {what}. Tables with the same names in {database} are emptied or replaced.", { what, database: <code>{current.database}</code> })}</p>}
      <p className="error-text" role="status">{msg(error)}</p>
      <div className="dialog-actions">
        <button type="button" className="button" onClick={onClose}>{tr("Cancel")}</button>
        {editing ? (
          <>
            {current && <button type="button" className="button" onClick={() => setEditing(false)}>{tr("Keep current")}</button>}
            <button form="target-form" className="button primary" disabled={working !== null || (mode === "paste" ? !url.trim() || !name.trim() : !connectionId)}>
              {tr(working === "saving" ? "Connecting…" : "Save target")}
            </button>
          </>
        ) : (
          <button type="button" className="button primary" disabled={working !== null || !current || tooBig} title={tooBig ? tr("Not enough storage in the target database") : undefined} onClick={() => void start()}>
            {tr(working === "starting" ? "Starting…" : "Start export")}
          </button>
        )}
      </div>
    </dialog>
  );
}
