import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { listExports } from "./etl/exports.js";
import { getTarget } from "./etl/targets.js";
import type { Dataset } from "./pipeline/schema.js";
import { projectDir, readLatestSchema, readSchema } from "./pipeline/storage.js";

export interface TableSummary {
  name: string;
  description: string;
  columns: number;
  /** Rows in the CSV, or null when the file is missing. */
  rows: number | null;
  primaryKey: string[];
  /** Tables this one points to. */
  references: string[];
}

export interface VersionSummary {
  version: string;
  createdAt: string;
  tables: TableSummary[];
  rows: number;
}

const counts = new Map<string, { mtimeMs: number; rows: number }>();

/** Data rows in a CSV, without the header. Line breaks inside quotes do not count. Cached by file time. */
async function countRows(file: string): Promise<number | null> {
  const info = await stat(file).catch(() => null);
  if (!info) return null;
  const cached = counts.get(file);
  if (cached?.mtimeMs === info.mtimeMs) return cached.rows;
  let lines = 0;
  let quoted = false;
  let last = 10;
  for await (const chunk of createReadStream(file) as AsyncIterable<Buffer>) {
    for (const byte of chunk) {
      if (byte === 34) quoted = !quoted; // "" toggles twice, so escaped quotes cancel out
      else if (byte === 10 && !quoted) lines++;
      last = byte;
    }
  }
  if (last !== 10) lines++; // no line break after the last row
  const rows = Math.max(0, lines - 1);
  counts.set(file, { mtimeMs: info.mtimeMs, rows });
  return rows;
}

async function summarize(dataset: Dataset, folder: string): Promise<TableSummary[]> {
  return Promise.all(
    dataset.tables.map(async (t) => ({
      name: t.name,
      description: t.description,
      columns: t.columns.length,
      rows: await countRows(path.join(folder, `${t.name}.csv`)),
      primaryKey: t.columns.filter((c) => c.primaryKey).map((c) => c.name),
      references: [...new Set(t.columns.flatMap((c) => (c.references ? [c.references] : [])))],
    })),
  );
}

export async function getVersion(project: string, version: string): Promise<VersionSummary | undefined> {
  const folder = path.join(projectDir(project), version);
  const dataset = await readSchema(project, version).catch(() => undefined);
  if (!dataset) return undefined;
  const tables = await summarize(dataset, folder);
  const { birthtime, mtime } = await stat(path.join(folder, "schema.json"));
  return { version, createdAt: (birthtime.getTime() ? birthtime : mtime).toISOString(), tables, rows: tables.reduce((n, t) => n + (t.rows ?? 0), 0) };
}

/** Everything the project page shows. Versions newest first. */
export async function getProjectDetail(project: string) {
  const entries = await readdir(projectDir(project));
  const names = entries.filter((e) => /^v\d+$/.test(e)).sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)));
  const versions = (await Promise.all(names.map((v) => getVersion(project, v)))).filter((v): v is VersionSummary => !!v);
  const latest = await readLatestSchema(project);
  const target = getTarget(project);
  const exports = listExports(project);
  return {
    name: project,
    latestVersion: versions[0]?.version ?? null,
    tables: latest && versions[0] ? versions[0].tables : [],
    versions,
    target: target ? { label: target.label, database: target.database, dialect: target.dialect } : null,
    exports: exports.slice(0, 5).map((e) => ({ id: e.id, name: e.name, version: e.version, status: e.status, startedAt: e.startedAt })),
    exportCount: exports.length,
  };
}
