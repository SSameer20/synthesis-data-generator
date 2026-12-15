"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, fileDownloadUrl, filePage, getProject, getVersionSummary, projectPage, type ProjectDetail, type TableSummary, type VersionSummary } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useShell } from "./app-shell";
import { Icon } from "./icons";
import { BackLink } from "./back-link";
import { InsightCards } from "./insight-cards";
import { DownloadMenu } from "./download-menu";
import { MenuButton } from "./menu-button";

const EXPORT_STATUS = { running: "blue", done: "green", partial: "amber", failed: "red" } as const;

const EXPORT_LABEL = { running: "Running", done: "Done", partial: "With issues", failed: "Failed" } as const;

const count = (n: number) => n.toLocaleString("en");

/** Loads data again after a rename, delete or new export elsewhere. */
function useLoad<T>(fetcher: () => Promise<T>) {
  const { renames } = useShell();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      setData(await fetcher());
      setError("");
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [fetcher]);
  useEffect(() => {
    void load();
  }, [load, renames]);
  return { data, error };
}

function PageSkeleton() {
  const { tr } = useI18n();
  return (
    <div aria-busy="true">
      <span className="sr-only" role="status">{tr("Loading")}</span>
      <div className="skeleton title-skeleton" />
      <div className="table-cards">{[0, 1, 2].map((i) => <div key={i} className="skeleton card-skeleton" />)}</div>
    </div>
  );
}

function TableCards({ project, version, tables }: { project: string; version: string; tables: TableSummary[] }) {
  const { tr } = useI18n();
  return (
    <ul className="table-cards">
      {tables.map((t) => (
        <li key={t.name} className="table-card-wrap">
          {t.rows !== null && (
            <a className="icon-button card-download" href={fileDownloadUrl(`${project}/${version}/${t.name}.csv`)} download title={tr("Download {name}", { name: `${t.name}.csv` })} aria-label={tr("Download {name}", { name: `${t.name}.csv` })}>
              <Icon name="download" />
            </a>
          )}
          <Link href={filePage(`${project}/${version}/${t.name}.csv`)} className="table-card">
            <span className="table-card-head">
              <Icon name="table" />
              <strong>{t.name}</strong>
            </span>
            <span className="table-card-rows">{t.rows === null ? tr("missing") : count(t.rows)}{t.rows !== null && <span className="muted"> {tr("rows")}</span>}</span>
            <span className="muted table-card-meta">
              {tr("{n} columns", { n: t.columns })}{t.primaryKey.length > 0 && ` · ${tr("key {columns}", { columns: t.primaryKey.join(", ") })}`}
            </span>
            {t.references.length > 0 && <span className="table-card-refs" dir="ltr">→ {t.references.join(", ")}</span>}
            {t.description && <span className="muted table-card-desc" dir="auto">{t.description}</span>}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** `/project/<name>`: the project's tables, versions and exports. */
export function ProjectView({ name }: { name: string }) {
  const { tr, msg, rich, time } = useI18n();
  const { projectActions } = useShell();
  const fetcher = useCallback(() => getProject(name), [name]);
  const { data: project, error } = useLoad<ProjectDetail>(fetcher);
  const dataSection = useRef<HTMLElement>(null);

  if (!project) return <section className="page project">{error ? <p className="notice error">{msg(error)}</p> : <PageSkeleton />}</section>;

  const latest = project.versions[0];
  const versions = tr(project.versions.length === 1 ? "{n} version" : "{n} versions", { n: project.versions.length });

  return (
    <section className="page project">
      <BackLink href="/new" label={tr("New chat")} />
      <header className="project-head">
        <div>
          <p className="crumbs">{tr("Project")}</p>
          <h1>{project.name}</h1>
          <p className="muted">
            {latest ? [versions, tr("latest {version}", { version: latest.version }), tr("{n} tables", { n: project.tables.length }), tr("{n} rows", { n: count(latest.rows) })].join(" · ") : tr("No data yet")}
            {project.target && <> · {rich("exports to {target}", { target: <strong>{project.target.label}</strong> })}</>}
          </p>
        </div>
        <div className="head-actions">
        <DownloadMenu project={project.name} versions={project.versions.map((v) => v.version)} />
        <MenuButton
          label={tr("Actions for {name}", { name: project.name })}
          items={[
            { label: tr("Rename"), onSelect: () => projectActions.rename(project.name) },
            ...(latest ? [{ label: tr("Export latest version"), onSelect: () => projectActions.export(project.name) }] : []),
            { label: tr("Data"), onSelect: () => dataSection.current?.scrollIntoView({ behavior: "smooth", block: "start" }) },
            { label: tr("Delete"), danger: true, onSelect: () => projectActions.remove(project.name) },
          ]}
        />
        </div>
      </header>

      {latest ? (
        <>
          <InsightCards project={project.name} version={latest.version} />
          <h2 className="section-title">{tr("Tables")} <span className="muted">{tr("in {version}", { version: latest.version })}</span></h2>
          <TableCards project={project.name} version={latest.version} tables={project.tables} />
        </>
      ) : (
        <p className="muted">{tr("Ask for data in a chat with {tag} to create the first version.", { tag: `@${project.name}` })}</p>
      )}

      <section ref={dataSection} id="data" className="project-section">
        <h2 className="section-title">{tr("Data")} <span className="muted">{versions}</span></h2>
        <ul className="version-list">
          {project.versions.map((v) => (
            <li key={v.version}>
              <Link href={projectPage(project.name, v.version)} className="version-row">
                <Icon name="chevron" className="chevron" />
                <strong>{v.version}</strong>
                {v === latest && <span className="badge green">{tr("Latest")}</span>}
                <span className="muted">{tr("{n} tables", { n: v.tables.length })} · {tr("{n} rows", { n: count(v.rows) })}</span>
                <span className="muted version-time">{time(v.createdAt)}</span>
              </Link>
              <button className="icon-button" title={tr("Export {name}", { name: v.version })} aria-label={tr("Export {name}", { name: v.version })} onClick={() => projectActions.export(project.name, v.version)}><Icon name="export" /></button>
            </li>
          ))}
        </ul>
      </section>

      {project.exports.length > 0 && (
        <section className="project-section">
          <h2 className="section-title">{tr("Exports")} <span className="muted">{project.exportCount}</span></h2>
          <ul className="version-list">
            {project.exports.map((e) => (
              <li key={e.id}>
                <Link href={`/exports/${e.id}`} className="version-row">
                  <Icon name="jobs" />
                  <strong>{e.name}</strong>
                  <span className={`badge ${EXPORT_STATUS[e.status]}`}>{tr(EXPORT_LABEL[e.status])}</span>
                  <span className="muted version-time">{time(e.startedAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}

/** `/project/<name>/data/<version>`: one version's tables and files. */
export function VersionView({ name, version }: { name: string; version: string }) {
  const { tr, msg, time } = useI18n();
  const { projectActions } = useShell();
  const router = useRouter();
  const fetcher = useCallback(() => getVersionSummary(name, version), [name, version]);
  const { data, error } = useLoad<VersionSummary>(fetcher);

  return (
    <section className="page project">
      <BackLink href={projectPage(name)} label={name} />
      <header className="project-head">
        <div>
          <h1>{name} <span className="muted">/ {version}</span></h1>
          {data && <p className="muted">{tr("{n} tables", { n: data.tables.length })} · {tr("{n} rows", { n: count(data.rows) })} · {tr("created {time}", { time: time(data.createdAt) })}</p>}
        </div>
        <div className="head-actions">
        <DownloadMenu project={name} versions={[version]} initial={version} />
        <MenuButton
          label={tr("Actions for {name}", { name: version })}
          items={[
            { label: tr("Export this version"), onSelect: () => projectActions.export(name, version) },
            { label: tr("Open schema"), onSelect: () => router.push(filePage(`${name}/${version}/schema.json`)) },
            { label: tr("Download {name}", { name: "schema.json" }), onSelect: () => window.location.assign(fileDownloadUrl(`${name}/${version}/schema.json`)) },
          ]}
        />
        </div>
      </header>
      {error && <p className="notice error">{msg(error)}</p>}
      {!data && !error && <PageSkeleton />}
      {data && <InsightCards project={name} version={version} />}
      {data && <h2 className="section-title">{tr("Tables")}</h2>}
      {data && <TableCards project={name} version={version} tables={data.tables} />}
      {data && (
        <p className="muted version-foot">
          {tr("Files:")} {data.tables.map((t, i) => <span key={t.name}>{i > 0 && ", "}<a href={fileDownloadUrl(`${name}/${version}/${t.name}.csv`)} download>{t.name}.csv</a></span>)}
        </p>
      )}
    </section>
  );
}
