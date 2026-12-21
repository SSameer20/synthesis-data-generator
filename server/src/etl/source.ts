import path from "node:path";
import { eachRow, FileRows, getCsvIndex, type Rows } from "../pipeline/csv.js";
import type { Column, Dataset, Table } from "../pipeline/schema.js";
import { readSchema, versionDir } from "../pipeline/storage.js";
import { primaryKey } from "./dialect.js";

/** One table of the version folder, with cells in schema column order. */
export interface SourceTable {
  table: Table;
  /** Read from the file when needed, so millions of rows do not fill the memory. */
  rows: Rows;
  /** Numbers of the rows that pass the source checks; only these are loaded. */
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
    const index = await getCsvIndex(file).catch(() => null);
    if (!index) {
      tables.set(table.name, { table, rows: [], valid: [], issues: [`${table.name}.csv is missing in ${version}.`] });
      continue;
    }
    const order = table.columns.map((c) => index.columns.indexOf(c.name));
    const issues = table.columns.filter((_, i) => order[i] < 0).map((c) => `Column ${c.name} is missing in ${table.name}.csv.`);
    tables.set(table.name, { table, rows: new FileRows(index, order), valid: Array.from({ length: index.rows }, (_, i) => i), issues });
  }
  return { project, version, dataset, tables };
}

/** Key of a row: its primary key cells, or null for tables without one. */
export function keyOf(table: Table, row: string[]): string | null {
  const keys = primaryKey(table);
  if (!keys.length) return null;
  return keys.map((k) => row[table.columns.indexOf(k)]).join("\u0001");
}

/**
 * A key to remember in a Set. Whole numbers take less memory than text, and other keys are copied: a piece
 * of a split string would keep the whole text it came from in memory.
 */
export const compactKey = (key: string): string | number => (/^[1-9]\d{0,14}$/.test(key) ? Number(key) : Buffer.from(key).toString());

const CHECKS: Record<Column["type"], RegExp> = {
  string: /[\s\S]*/,
  integer: /^-?\d+$/,
  decimal: /^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/,
  boolean: /^(true|false|t|f|yes|no|y|n|1|0)$/i,
  date: /^\d{4}-\d\d-\d\d$/,
  datetime: /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?$/i,
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  json: /^\s*[[{][\s\S]*[\]}]\s*$/,
  xml: /^\s*<[\s\S]*>\s*$/,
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
export async function checkSource(source: Source): Promise<SourceCheck[]> {
  const keySets = new Map<string, Set<string | number>>();
  const results: SourceCheck[] = [];
  for (const s of source.tables.values()) {
    const { table, rows } = s;
    const seen = new Set<string | number>();
    const check: SourceCheck = { table: table.name, rows: rows.length, valid: 0, duplicateKeys: 0, missingRequired: 0, badValues: 0, orphans: 0 };
    /** Counts why a row is left out, or returns true. */
    const isValid = (row: string[]): boolean => {
      const text = keyOf(table, row);
      if (text !== null) {
        const key = compactKey(text);
        if (seen.has(key)) return (check.duplicateKeys++, false);
        seen.add(key);
      }
      for (const [j, c] of table.columns.entries()) {
        const cell = row[j];
        if (cell === "") {
          if (!c.nullable || c.primaryKey) return (check.missingRequired++, false);
        } else if (!CHECKS[c.type].test(cell.trim())) {
          return (check.badValues++, false);
        }
      }
      return true;
    };
    const valid: number[] = [];
    await eachRow(rows, null, (row, i) => {
      if (isValid(row)) valid.push(i);
    });
    s.valid = valid;
    check.valid = s.valid.length;
    keySets.set(table.name, seen);
    results.push(check);
  }
  for (const s of source.tables.values()) {
    const check = results.find((r) => r.table === s.table.name)!;
    const links = s.table.columns.flatMap((c, j) => {
      const parent = c.references && keySets.get(c.references);
      return parent ? [{ j, parent }] : [];
    });
    if (!links.length) continue;
    await eachRow(s.rows, s.valid, (row) => {
      for (const { j, parent } of links) if (row[j] !== "" && !parent.has(compactKey(row[j]))) check.orphans++;
    });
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
