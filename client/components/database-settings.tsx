"use client";

import { useEffect, useState } from "react";
import { addConnection, errorMessage, getTargets, removeConnection, renameConnection, type Dialect, type Targets } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { ConfirmDialog } from "./confirm-dialog";
import { Icon } from "./icons";
import { RenameDialog } from "./rename-dialog";

const TYPES: Record<Dialect, { name: string; example: string }> = {
  postgres: { name: "PostgreSQL", example: "postgresql://user:password@host:5432/database" },
  mysql: { name: "MySQL", example: "mysql://user:password@host:3306/database" },
  sqlserver: { name: "SQL Server", example: "sqlserver://user:password@host:1433/database?trustServerCertificate=true" },
  oracle: { name: "Oracle", example: "oracle://user:password@host:1521/SERVICE_NAME" },
};

/** Saved database servers. Export picks one per project and creates a database on it. */
export function DatabaseSettings() {
  const { tr, msg } = useI18n();
  const [targets, setTargets] = useState<Targets | null>(null);
  const [dialect, setDialect] = useState<Dialect>("postgres");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const [notice, setNotice] = useState({ text: "", error: false });

  const load = () => getTargets().then(setTargets, (e) => setNotice({ text: errorMessage(e), error: true }));
  useEffect(() => {
    void load();
  }, []);

  async function save() {
    setSaving(true);
    setNotice({ text: "", error: false });
    try {
      const saved = await addConnection(name.trim(), dialect, url.trim());
      setUrl(""); // the connection string is not kept in the page
      setName("");
      setNotice({ text: tr('Connected and saved "{name}".', { name: saved.name }), error: false });
      await load();
    } catch (e) {
      setNotice({ text: errorMessage(e), error: true });
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: string) {
    await removeConnection(id);
    setRemoving(null);
    setNotice({ text: "", error: false });
    await load();
  }

  return (
    <section className="settings-section databases">
      <p className="muted section-intro">{tr("Servers to export datasets to. Each project gets its own database on the server you pick when exporting.")}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="setting-row">
        <label className="setting-label" htmlFor="connection-name">{tr("Name")}</label>
        <div className="setting-control">
        <input
          id="connection-name"
          className="connection-name"
          maxLength={40}
          autoComplete="off"
          placeholder={tr("e.g. {example}", { example: "local-postgres, demo-db" })}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        </div>
        </div>
        <div className="setting-row">
        <label className="setting-label" htmlFor="connection-url">{tr("Connection string")}</label>
        <div className="setting-control">
        <div className="field-row">
          <select aria-label={tr("Database type")} value={dialect} onChange={(e) => setDialect(e.target.value as Dialect)}>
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
        <p className="muted">{tr("Checked before saving and stored on the server in targets.config.json. From then on only its name is shown, here and when exporting.")}</p>
        </div>
        </div>
        <div className="settings-actions setting-offset">
          <button className="button primary" disabled={saving || !url.trim() || !name.trim()}>{tr(saving ? "Connecting" : "Save connection")}</button>
        </div>
      </form>
      {targets && targets.connections.length > 0 && (
        <ul className="connection-list">
          {targets.connections.map((c) => (
            <li key={c.id}>
              <strong className="connection-title">{c.name}</strong>
              <span className="badge accent">{TYPES[c.dialect].name}</span>
              <code className="secret" aria-label={tr("Connection string hidden")}>••••••••••••</code>
              <span className="muted used-by" title={c.projects.join(", ")}>{c.projects.length ? tr("Used by {projects}", { projects: c.projects.join(", ") }) : tr("Not used yet")}{c.sources.length > 0 && ` · ${tr("schema source: {names}", { names: c.sources.join(", ") })}`}</span>
              <button type="button" className="icon-button" aria-label={tr("Rename {name}", { name: c.name })} title={tr("Rename")} onClick={() => setRenaming({ id: c.id, name: c.name })}>
                <Icon name="pen" />
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={tr("Remove {name}", { name: c.name })}
                title={tr(c.projects.length ? "Used by a project" : "Remove")}
                disabled={c.projects.length > 0}
                onClick={() => setRemoving({ id: c.id, name: c.name })}
              >
                <Icon name="trash" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p role="status" className={notice.error ? "error-text" : ""}>{msg(notice.text)}</p>
      {removing && (
        <ConfirmDialog
          title={tr("Remove connection")}
          message={tr('"{name}" will be removed from the saved servers. The databases on it stay.', { name: removing.name })}
          action={tr("Remove")}
          onConfirm={() => remove(removing.id)}
          onClose={() => setRemoving(null)}
        />
      )}
      {renaming && (
        <RenameDialog
          kind="connection"
          current={renaming.name}
          validate={(n) =>
            n.length > 40 ? tr("Use up to {n} characters.", { n: 40 })
              : targets?.connections.some((c) => c.id !== renaming.id && c.name.toLowerCase() === n.toLowerCase()) ? tr("A connection with this name already exists.")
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
