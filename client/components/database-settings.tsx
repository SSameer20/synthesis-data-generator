"use client";

import { useEffect, useState } from "react";
import { addConnection, errorMessage, getTargets, removeConnection, renameConnection, setStorageLimit, type Dialect, type Targets } from "@/lib/api";
import { Icon } from "./icons";
import { RenameDialog } from "./rename-dialog";

const TYPES: Record<Dialect, { name: string; example: string }> = {
  postgres: { name: "PostgreSQL", example: "postgresql://user:password@host:5432/database" },
  mysql: { name: "MySQL", example: "mysql://user:password@host:3306/database" },
};

/** Saved database servers. Export picks one per project and creates a database on it. */
export function DatabaseSettings() {
  const [targets, setTargets] = useState<Targets | null>(null);
  const [dialect, setDialect] = useState<Dialect>("postgres");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [limit, setLimit] = useState("");
  const [saving, setSaving] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [notice, setNotice] = useState({ text: "", error: false });

  const load = () => getTargets().then(setTargets, (e) => setNotice({ text: errorMessage(e), error: true }));
  useEffect(() => {
    void load();
  }, []);

  async function save() {
    setSaving(true);
    setNotice({ text: "", error: false });
    try {
      const saved = await addConnection(name.trim(), dialect, url.trim(), Number(limit) > 0 ? Number(limit) : undefined);
      setLimit("");
      setUrl(""); // the connection string is not kept in the page
      setName("");
      setNotice({ text: `Connected and saved "${saved.name}".`, error: false });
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

  async function saveLimit(id: string, value: string) {
    setNotice({ text: "", error: false });
    try {
      await setStorageLimit(id, Number(value) > 0 ? Number(value) : null);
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
        <label htmlFor="connection-name">Name</label>
        <input
          id="connection-name"
          className="connection-name"
          maxLength={40}
          autoComplete="off"
          placeholder="e.g. local-postgres, demo-db"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <label htmlFor="connection-url">Connection string</label>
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
        <label htmlFor="connection-limit">Storage limit in MB (optional)</label>
        <input id="connection-limit" type="number" min={1} step="any" inputMode="decimal" placeholder="e.g. 10240 for a 10 GB plan" value={limit} onChange={(e) => setLimit(e.target.value)} />
        <p className="muted">The SQL agent compares the storage a load needs with what is left under this limit and stops before inserting when it does not fit. SQL cannot read free disk space, so without a limit it only reports sizes.</p>
        <p className="muted">Checked before saving and stored on the server in targets.config.json. From then on only its name is shown, here and when exporting.</p>
        <div className="settings-actions">
          <button className="button primary" disabled={saving || !url.trim() || !name.trim()}>{saving ? "Connecting" : "Save connection"}</button>
        </div>
      </form>
      {targets && targets.connections.length > 0 && (
        <ul className="connection-list">
          {targets.connections.map((c) => (
            <li key={c.id}>
              <strong className="connection-title">{c.name}</strong>
              <span className="badge violet">{TYPES[c.dialect].name}</span>
              <code className="secret" aria-label="Connection string hidden">••••••••••••</code>
              <span className="muted used-by" title={c.projects.join(", ")}>{c.projects.length ? `Used by ${c.projects.join(", ")}` : "Not used yet"}{c.sources.length > 0 && ` · schema source: ${c.sources.join(", ")}`}</span>
              <label className="connection-limit" title="Storage limit for the capacity check">
                <input
                  key={c.storageLimitMb ?? "none"}
                  type="number"
                  min={1}
                  step="any"
                  aria-label={`Storage limit of ${c.name} in MB`}
                  placeholder="No limit"
                  defaultValue={c.storageLimitMb ?? ""}
                  onBlur={(e) => {
                    if (e.target.value !== String(c.storageLimitMb ?? "")) void saveLimit(c.id, e.target.value);
                  }}
                />
                MB
              </label>
              <button type="button" className="icon-button" aria-label={`Rename ${c.name}`} title="Rename" onClick={() => setRenaming({ id: c.id, name: c.name })}>
                <Icon name="pen" />
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove ${c.name}`}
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
      {renaming && (
        <RenameDialog
          kind="connection"
          current={renaming.name}
          validate={(n) =>
            n.length > 40 ? "Use up to 40 characters."
              : targets?.connections.some((c) => c.id !== renaming.id && c.name.toLowerCase() === n.toLowerCase()) ? "A connection with this name already exists."
              : undefined}
          onSave={async (n) => {
            await renameConnection(renaming.id, n);
            setRenaming(null);
            await load();
          }}
          onClose={() => setRenaming(null)}
        />
      )}
    </section>
  );
}
