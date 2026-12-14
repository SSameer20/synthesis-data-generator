import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import * as z from "zod";
import { findRows, getCsvIndex, readRows, readRowsAt } from "./csv.js";
import { projectDir, versionDir } from "./storage.js";

/** Rows shown per table at most; more are better viewed in the data folder. */
export const MAX_RECORDS = 50;
const MAX_CELL = 200;

export const recordQuerySchema = z.object({
  tables: z.array(z.string()).describe("Tables to read from; empty = every table"),
  limit: z.number().int().positive().nullable().describe("Rows per table the user asked for, such as 2; null = 5"),
  random: z.boolean().describe("The user asks for random rows rather than the first ones"),
  filters: z
    .array(z.object({ column: z.string(), op: z.enum(["equals", "contains", "greater_than", "less_than"]), value: z.string() }))
    .describe("Conditions on column values, usually none"),
  version: z.string().nullable().describe('A version the user names, such as "v2"; null = latest'),
});

/** What to read: decided by intake, run by code. */
export type RecordQuery = z.infer<typeof recordQuerySchema>;

export interface Records {
  table: string;
  columns: string[];
  rows: string[][];
  /** Rows that matched before the limit. */
  matched: number;
  total: number;
}

export interface RecordsResult {
  version?: string;
  tables: Records[];
  /** Tables asked for that do not exist. */
  unknown: string[];
  /** Every table of the version. */
  available: string[];
}

/** The highest vN folder with a schema. */
async function latestVersion(project: string): Promise<string | undefined> {
  const entries = await readdir(projectDir(project)).catch(() => [] as string[]);
  const numbers = entries.map((e) => Number(/^v(\d+)$/.exec(e)?.[1] ?? 0)).filter(Boolean).sort((a, b) => b - a);
  return numbers.map((n) => `v${n}`).find((v) => existsSync(path.join(versionDir(project, v), "schema.json")));
}

const compare = (a: string, b: string) => {
  const x = Number(a);
  const y = Number(b);
  return a.trim() !== "" && b.trim() !== "" && Number.isFinite(x) && Number.isFinite(y) ? x - y : a.localeCompare(b);
};

function matches(op: RecordQuery["filters"][number]["op"], cell: string, value: string): boolean {
  switch (op) {
    case "equals": return cell.trim().toLowerCase() === value.trim().toLowerCase();
    case "contains": return cell.toLowerCase().includes(value.toLowerCase());
    case "greater_than": return compare(cell, value) > 0;
    case "less_than": return compare(cell, value) < 0;
  }
}

/** Picks `count` distinct indexes in order. `random` defaults to Math.random; tests pass a fixed one. */
function sample(size: number, count: number, random: () => number): number[] {
  const picked = new Set<number>();
  while (picked.size < Math.min(count, size)) picked.add(Math.floor(random() * size));
  return [...picked].sort((a, b) => a - b);
}

/** Reads existing rows from the generated CSV files. Never generates or changes data. */
export async function readRecords(project: string, query: RecordQuery, random: () => number = Math.random): Promise<RecordsResult> {
  const version = query.version && existsSync(path.join(versionDir(project, query.version), "schema.json")) ? query.version : await latestVersion(project);
  if (!version) return { tables: [], unknown: [], available: [] };
  const files = (await readdir(versionDir(project, version))).filter((f) => f.endsWith(".csv")).map((f) => f.slice(0, -4));
  const byName = (name: string) => files.find((f) => f.toLowerCase() === name.trim().toLowerCase());
  const wanted = query.tables.length ? query.tables : files;
  const unknown = wanted.filter((t) => !byName(t));
  const limit = Math.min(query.limit ?? 5, MAX_RECORDS);
  const tables: Records[] = [];
  for (const name of [...new Set(wanted.map(byName).filter((t): t is string => !!t))]) {
    const index = await getCsvIndex(path.join(versionDir(project, version), `${name}.csv`));
    const { columns } = index;
    // A filter on a column this table lacks does not apply to it.
    const filters = query.filters.map((f) => ({ ...f, index: columns.findIndex((c) => c.toLowerCase() === f.column.toLowerCase()) })).filter((f) => f.index >= 0);
    // Only filters need a pass over the file; otherwise the index gives the count and the rows directly.
    const hits = filters.length ? await findRows(index, (r) => filters.every((f) => matches(f.op, r[f.index] ?? "", f.value))) : null;
    const matched = hits?.length ?? index.rows;
    const picked = query.random ? sample(matched, limit, random) : null;
    const chosen = hits
      ? await readRowsAt(index, picked ? picked.map((i) => hits[i]) : hits.subarray(0, limit))
      : picked ? await readRowsAt(index, picked) : await readRows(index, 0, limit);
    tables.push({
      table: name,
      columns,
      rows: chosen.map((r) => columns.map((_, i) => ((r[i] ?? "").length > MAX_CELL ? `${r[i].slice(0, MAX_CELL)}…` : r[i] ?? ""))),
      matched,
      total: index.rows,
    });
  }
  return { version, tables, unknown, available: files };
}

/** A short reply above the tables. */
export function describeRecords(project: string, result: RecordsResult, random: boolean): string {
  if (!result.version) return `${project} has no generated data yet. Ask me to create some first.`;
  const shown = result.tables.filter((t) => t.rows.length);
  const parts = [
    shown.length
      ? `${random ? "Random" : "First"} ${shown.map((t) => `${t.rows.length} of ${t.matched.toLocaleString("en")}${t.matched !== t.total ? ` matching` : ""} rows from ${t.table}`).join(", ")} (${project} ${result.version}).`
      : `No rows match in ${project} ${result.version}.`,
    result.unknown.length > 0 && `No table named ${result.unknown.join(", ")}; tables are ${result.available.join(", ") || "none"}.`,
  ];
  return parts.filter(Boolean).join(" ");
}
