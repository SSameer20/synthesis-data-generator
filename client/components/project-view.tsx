"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, fileDownloadUrl, filePage, getProject, getVersionSummary, projectPage, type ProjectDetail, type TableSummary, type VersionSummary } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { useShell } from "./app-shell";
import { Icon } from "./icons";
import { BackLink } from "./back-link";
import { InsightCards } from "./insight-cards";
import { DownloadMenu } from "./download-menu";
import { MenuButton } from "./menu-button";

const EXPORT_STATUS = { running: "violet", done: "green", partial: "amber", failed: "red" } as const;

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
  return (
    <div aria-busy="true">
      <span className="sr-only" role="status">Loading</span>
      <div className="skeleton title-skeleton" />
      <div className="table-cards">{[0, 1, 2].map((i) => <div key={i} className="skeleton card-skeleton" />)}</div>
    </div>
  );
}

function TableCards({ project, version, tables }: { project: string; version: string; tables: TableSummary[] }) {
  return (
    <ul className="table-cards">
      {tables.map((t) => (
        <li key={t.name} className="table-card-wrap">
          {t.rows !== null && (
            <a className="icon-button card-download" href={fileDownloadUrl(`${project}/${version}/${t.name}.csv`)} download title={`Download ${t.name}.csv`} aria-label={`Download ${t.name}.csv`}>
              <Icon name="download" />
            </a>
          )}
          <Link href={filePage(`${project}/${version}/${t.name}.csv`)} className="table-card">
            <span className="table-card-head">
              <Icon name="table" />
              <strong>{t.name}</strong>
            </span>
            <span className="table-card-rows">{t.rows === null ? "missing" : count(t.rows)}<span className="muted"> rows</span></span>
            <span className="muted table-card-meta">
              {t.columns} columns{t.primaryKey.length > 0 && ` · key ${t.primaryKey.join(", ")}`}
            </span>
            {t.references.length > 0 && <span className="table-card-refs">→ {t.references.join(", ")}</span>}
            {t.description && <span className="muted table-card-desc">{t.description}</span>}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** `/project/<name>`: the project's tables, versions and exports. */
export function ProjectView({ name }: { name: string }) {
  const { projectActions } = useShell();
  const fetcher = useCallback(() => getProject(name), [name]);
  const { data: project, error } = useLoad<ProjectDetail>(fetcher);
  const dataSection = useRef<HTMLElement>(null);

  if (!project) return <section className="page project">{error ? <p className="notice error">{error}</p> : <PageSkeleton />}</section>;

  const latest = project.versions[0];

  return (
    <section className="page project">
      <BackLink href="/" label="Home" />
      <header className="project-head">
        <div>
          <p className="crumbs">Project</p>
          <h1>{project.name}</h1>
          <p className="muted">
            {latest ? `${project.versions.length} version${project.versions.length === 1 ? "" : "s"} · latest ${latest.version} · ${project.tables.length} tables · ${count(latest.rows)} rows` : "No data yet"}
            {project.target && <> · exports to <strong>{project.target.label}</strong></>}
          </p>
        </div>
        <div className="head-actions">
        <DownloadMenu project={project.name} versions={project.versions.map((v) => v.version)} />
        <MenuButton
          label={`Actions for ${project.name}`}
          items={[
            { label: "Rename", onSelect: () => projectActions.rename(project.name) },
            ...(latest ? [{ label: "Export latest version", onSelect: () => projectActions.export(project.name) }] : []),
            { label: "Data", onSelect: () => dataSection.current?.scrollIntoView({ behavior: "smooth", block: "start" }) },
            { label: "Delete", danger: true, onSelect: () => projectActions.remove(project.name) },
          ]}
        />
        </div>
      </header>

      {latest ? (
        <>
          <InsightCards project={project.name} version={latest.version} />
          <h2 className="section-title">Tables <span className="muted">in {latest.version}</span></h2>
          <TableCards project={project.name} version={latest.version} tables={project.tables} />
        </>
      ) : (
        <p className="muted">Ask for data in a chat with @{project.name} to create the first version.</p>
      )}

      <section ref={dataSection} id="data" className="project-section">
        <h2 className="section-title">Data <span className="muted">{project.versions.length} {project.versions.length === 1 ? "version" : "versions"}</span></h2>
        <ul className="version-list">
          {project.versions.map((v) => (
            <li key={v.version}>
              <Link href={projectPage(project.name, v.version)} className="version-row">
                <Icon name="chevron" className="chevron" />
                <strong>{v.version}</strong>
                {v === latest && <span className="badge green">Latest</span>}
                <span className="muted">{v.tables.length} tables · {count(v.rows)} rows</span>
                <span className="muted version-time">{formatTime(v.createdAt)}</span>
              </Link>
              <button className="icon-button" title={`Export ${v.version}`} aria-label={`Export ${v.version}`} onClick={() => projectActions.export(project.name, v.version)}><Icon name="export" /></button>
            </li>
          ))}
        </ul>
      </section>

      {project.exports.length > 0 && (
        <section className="project-section">
          <h2 className="section-title">Exports <span className="muted">{project.exportCount}</span></h2>
          <ul className="version-list">
            {project.exports.map((e) => (
              <li key={e.id}>
                <Link href={`/exports/${e.id}`} className="version-row">
                  <Icon name="jobs" />
                  <strong>{e.name}</strong>
                  <span className={`badge ${EXPORT_STATUS[e.status]}`}>{EXPORT_LABEL[e.status]}</span>
                  <span className="muted version-time">{formatTime(e.startedAt)}</span>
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
          {data && <p className="muted">{data.tables.length} tables · {count(data.rows)} rows · created {formatTime(data.createdAt)}</p>}
        </div>
        <div className="head-actions">
        <DownloadMenu project={name} versions={[version]} initial={version} />
        <MenuButton
          label={`Actions for ${version}`}
          items={[
            { label: "Export this version", onSelect: () => projectActions.export(name, version) },
            { label: "Open schema", onSelect: () => router.push(filePage(`${name}/${version}/schema.json`)) },
            { label: "Download schema.json", onSelect: () => window.location.assign(fileDownloadUrl(`${name}/${version}/schema.json`)) },
          ]}
        />
        </div>
      </header>
      {error && <p className="notice error">{error}</p>}
      {!data && !error && <PageSkeleton />}
      {data && <InsightCards project={name} version={version} />}
      {data && <h2 className="section-title">Tables</h2>}
      {data && <TableCards project={name} version={version} tables={data.tables} />}
      {data && (
        <p className="muted version-foot">
          Files: {data.tables.map((t, i) => <span key={t.name}>{i > 0 && ", "}<a href={fileDownloadUrl(`${name}/${version}/${t.name}.csv`)} download>{t.name}.csv</a></span>)}
        </p>
      )}
    </section>
  );
}
