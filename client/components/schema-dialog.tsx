"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { errorMessage, getDatabases, getSchemaReference, getTargets, type Attachment, type Targets } from "@/lib/api";
import { Icon } from "./icons";

interface Props {
  onAttach: (attachment: Attachment) => void;
  onClose: () => void;
}

/**
 * Reads the design of a production or staging database (tables, columns, types, keys; no rows) and attaches
 * it to the message as a .sql schema to replicate. The database is then never used as an export target.
 */
export function SchemaDialog({ onAttach, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [targets, setTargets] = useState<Targets | null>(null);
  const [connectionId, setConnectionId] = useState("");
  const [databases, setDatabases] = useState<string[] | null>(null);
  const [database, setDatabase] = useState("");
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    dialog.current?.showModal();
    getTargets().then((t) => {
      setTargets(t);
      setConnectionId(t.connections[0]?.id ?? "");
    }, (e) => setError(errorMessage(e)));
  }, []);

  useEffect(() => {
    if (!connectionId) return;
    let live = true;
    setDatabases(null);
    setDatabase("");
    setError("");
    getDatabases(connectionId).then(
      (list) => {
        if (!live) return;
        setDatabases(list);
        setDatabase(list[0] ?? "");
      },
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [connectionId]);

  async function read() {
    setError("");
    setReading(true);
    try {
      const { name, size, text, truncated } = await getSchemaReference(connectionId, database);
      onAttach({ name, size, text, truncated });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setReading(false);
    }
  }

  return (
    <dialog ref={dialog} className="export-dialog schema-dialog" onClose={onClose} aria-labelledby="schema-title">
      <h2 id="schema-title"><Icon name="database" />Schema from a database</h2>
      <p className="confirm-message">The SQL agent reads the tables, columns, types, keys and constraints from the database catalog. No rows are read. The schema is attached to your message so the dataset replicates it; exports go to a new test database, never this one.</p>
      {!targets && !error && <p className="muted"><span className="spinner inline" /> Loading connections</p>}
      {targets && targets.connections.length === 0 && (
        <p className="hint">No saved connections yet. Add the production or staging server in <Link href="/settings" onClick={onClose}>Settings</Link> first.</p>
      )}
      {targets && targets.connections.length > 0 && (
        <form
          id="schema-form"
          onSubmit={(e) => {
            e.preventDefault();
            void read();
          }}
        >
          <label htmlFor="schema-connection">Connection</label>
          <select id="schema-connection" value={connectionId} onChange={(e) => setConnectionId(e.target.value)}>
            {targets.connections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <label htmlFor="schema-database">Database</label>
          {databases === null && !error ? (
            <p className="muted"><span className="spinner inline" /> Listing databases</p>
          ) : (
            <select id="schema-database" value={database} onChange={(e) => setDatabase(e.target.value)} disabled={!databases?.length}>
              {databases?.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          )}
        </form>
      )}
      <p className="error-text" role="status">{error}</p>
      <div className="dialog-actions">
        <button type="button" className="button" onClick={onClose}>Cancel</button>
        <button form="schema-form" className="button primary" disabled={reading || !connectionId || !database}>
          {reading ? "Reading schema…" : "Attach schema"}
        </button>
      </div>
    </dialog>
  );
}
