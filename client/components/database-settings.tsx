"use client";

import { useEffect, useState } from "react";
import { addConnection, errorMessage, getTargets, removeConnection, type Dialect, type Targets } from "@/lib/api";
import { Icon } from "./icons";

const TYPES: Record<Dialect, { name: string; example: string }> = {
  postgres: { name: "PostgreSQL", example: "postgresql://user:password@host:5432/database" },
  mysql: { name: "MySQL", example: "mysql://user:password@host:3306/database" },
};

/** Saved database servers. Export picks one per project and creates a database on it. */
export function DatabaseSettings() {
  const [targets, setTargets] = useState<Targets | null>(null);
  const [dialect, setDialect] = useState<Dialect>("postgres");
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState({ text: "", error: false });

  const load = () => getTargets().then(setTargets, (e) => setNotice({ text: errorMessage(e), error: true }));
  useEffect(() => {
    void load();
  }, []);

  async function save() {
    setSaving(true);
    setNotice({ text: "", error: false });
    try {
      const { label } = await addConnection(dialect, url.trim());
      setUrl(""); // the password is not kept in the page
      setNotice({ text: `Connected and saved ${label}.`, error: false });
      await load();
    } catch (e) {
      setNotice({ text: errorMessage(e), error: true });
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: string) {
    setNotice({ text: "", error: false });
    try {
      await removeConnection(id);
      await load();
    } catch (e) {
      setNotice({ text: errorMessage(e), error: true });
    }
  }

  return (
    <section className="page settings databases">
      <h2>Databases</h2>
      <p className="muted">Servers to export datasets to. Each project gets its own database on the server you pick when exporting.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label htmlFor="connection-url">Connection</label>
        <div className="field-row">
          <select aria-label="Database type" value={dialect} onChange={(e) => setDialect(e.target.value as Dialect)}>
            {(Object.keys(TYPES) as Dialect[]).map((d) => <option key={d} value={d}>{TYPES[d].name}</option>)}
          </select>
          <input
            id="connection-url"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={TYPES[dialect].example}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </div>
        <p className="muted">Checked before saving. Stored on the server in targets.config.json; the password is never shown again.</p>
        <div className="settings-actions">
          <button className="button primary" disabled={saving || !url.trim()}>{saving ? "Connecting" : "Save connection"}</button>
        </div>
      </form>
      {targets && targets.connections.length > 0 && (
        <ul className="connection-list">
          {targets.connections.map((c) => (
            <li key={c.id}>
              <span className="badge violet">{TYPES[c.dialect].name}</span>
              <code title={c.label}>{c.label}</code>
              <span className="muted">{c.projects.length ? `Used by ${c.projects.join(", ")}` : "Not used yet"}</span>
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove ${c.label}`}
                title={c.projects.length ? "Used by a project" : "Remove"}
                disabled={c.projects.length > 0}
                onClick={() => void remove(c.id)}
              >
                <Icon name="trash" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p role="status" className={notice.error ? "error-text" : ""}>{notice.text}</p>
    </section>
  );
}
