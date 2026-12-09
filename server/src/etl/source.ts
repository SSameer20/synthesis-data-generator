import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseCsv } from "../pipeline/files.js";
import type { Column, Dataset, Table } from "../pipeline/schema.js";
import { readSchema, versionDir } from "../pipeline/storage.js";
import { primaryKey } from "./dialect.js";

/** One table of the version folder, with cells in schema column order. */
export interface SourceTable {
  table: Table;
  rows: string[][];
  /** Rows that pass the source checks; only these are loaded. */
  valid: number[];
  issues: string[];
}

export interface Source {
  project: string;
  version: string;
  dataset: Dataset;
  tables: Map<string, SourceTable>;
}

export async function readSource(project: string, version: string): Promise<Source> {
  const dataset = await readSchema(project, version);
  const tables = new Map<string, SourceTable>();
  for (const table of dataset.tables) {
    const file = path.join(versionDir(project, version), `${table.name}.csv`);
    const text = await readFile(file, "utf8").catch(() => null);
    if (text === null) {
      tables.set(table.name, { table, rows: [], valid: [], issues: [`${table.name}.csv is missing in ${version}.`] });
      continue;
    }
    const [header = [], ...raw] = parseCsv(text);
    const index = table.columns.map((c) => header.indexOf(c.name));
    const issues = table.columns.filter((_, i) => index[i] < 0).map((c) => `Column ${c.name} is missing in ${table.name}.csv.`);
    const rows = raw.map((r) => index.map((i) => (i < 0 ? "" : (r[i] ?? ""))));
    tables.set(table.name, { table, rows, valid: rows.map((_, i) => i), issues });
  }
  return { project, version, dataset, tables };
}

/** Key of a row: its primary key cells, or null for tables without one. */
export function keyOf(table: Table, row: string[]): string | null {
  const keys = primaryKey(table);
  if (!keys.length) return null;
  return keys.map((k) => row[table.columns.indexOf(k)]).join("\u0001");
}

const CHECKS: Record<Column["type"], RegExp> = {
  string: /[\s\S]*/,
  integer: /^-?\d+$/,
  decimal: /^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/,
  boolean: /^(true|false|t|f|yes|no|y|n|1|0)$/i,
  date: /^\d{4}-\d\d-\d\d$/,
  datetime: /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?$/i,
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
};

export interface SourceCheck {
  table: string;
  rows: number;
  valid: number;
  duplicateKeys: number;
  missingRequired: number;
  badValues: number;
  /** Rows whose foreign key points to a parent row that is not in the source. Loaded, but the constraint will be skipped. */
  orphans: number;
}

/** ETL tool check_source: leaves out rows the target would refuse, so one bad row never fails a whole batch. */
export function checkSource(source: Source): SourceCheck[] {
  const keySets = new Map<string, Set<string>>();
  const results: SourceCheck[] = [];
  for (const s of source.tables.values()) {
    const { table, rows } = s;
    const seen = new Set<string>();
    const check: SourceCheck = { table: table.name, rows: rows.length, valid: 0, duplicateKeys: 0, missingRequired: 0, badValues: 0, orphans: 0 };
    s.valid = rows.flatMap((row, i) => {
      const key = keyOf(table, row);
      if (key !== null) {
        if (seen.has(key)) return (check.duplicateKeys++, []);
        seen.add(key);
      }
      for (const [j, c] of table.columns.entries()) {
        const cell = row[j];
        if (cell === "") {
          if (!c.nullable || c.primaryKey) return (check.missingRequired++, []);
        } else if (!CHECKS[c.type].test(cell.trim())) {
          return (check.badValues++, []);
        }
      }
      return [i];
    });
    check.valid = s.valid.length;
    keySets.set(table.name, seen);
    results.push(check);
  }
  for (const s of source.tables.values()) {
    const check = results.find((r) => r.table === s.table.name)!;
    for (const [j, c] of s.table.columns.entries()) {
      const parent = c.references && keySets.get(c.references);
      if (!parent) continue;
      for (const i of s.valid) if (s.rows[i][j] !== "" && !parent.has(s.rows[i][j])) check.orphans++;
    }
  }
  for (const r of results) {
    const s = source.tables.get(r.table)!;
    if (r.duplicateKeys) s.issues.push(`${r.duplicateKeys} rows repeat a primary key and are left out.`);
    if (r.missingRequired) s.issues.push(`${r.missingRequired} rows miss a required value and are left out.`);
    if (r.badValues) s.issues.push(`${r.badValues} rows have a value of the wrong type and are left out.`);
    if (r.orphans) s.issues.push(`${r.orphans} foreign key values point to rows not in the source.`);
  }
  return results;
}
