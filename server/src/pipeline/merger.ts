import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Batch } from "./generator.js";
import type { Table } from "./schema.js";
import { toCsvLine, versionDir } from "./storage.js";

// Hidden from the dashboard, and deleted after the merge.
const partsDir = (project: string, version: string) => path.join(versionDir(project, version), ".parts");
/** Names a batch within its version. LangGraph copies batches, so they cannot be compared directly. */
export const partName = (b: Batch) => `${b.table}.${b.start}.${b.columnStart}`;
const partFile = (b: Batch) => path.join(partsDir(b.project, b.version), `${partName(b)}.json`);

/** Saves one generator's cells in a file of its own, so parallel generators never share a file. */
export async function writePart(batch: Batch, rows: string[][]): Promise<void> {
  await mkdir(partsDir(batch.project, batch.version), { recursive: true });
  await writeFile(partFile(batch), JSON.stringify(rows));
}

async function readPart(batch: Batch): Promise<string[][]> {
  const rows: string[][] = JSON.parse(await readFile(partFile(batch), "utf8"));
  if (rows.length !== batch.count || rows.some((row) => row.length !== batch.columns.length)) {
    throw new Error("a part has missing rows or columns");
  }
  return rows;
}

/**
 * Joins a table's parts into one CSV, in row and column order. Rows are kept only when all
 * their columns are there, so cells never shift. Batches named in `failed` were already reported.
 */
export async function mergeTable(table: Table, batches: Batch[], failed: Set<string>): Promise<{ written: number; errors: string[] }> {
  const { project, version } = batches[0];
  const header = table.columns.map((c) => c.name);
  const errors: string[] = [];
  const temporary = path.join(partsDir(project, version), `${table.name}.csv`);
  let written = 0;

  const starts = [...new Set(batches.map((b) => b.start))].sort((a, b) => a - b);
  for (const start of starts) {
    const slices = batches.filter((b) => b.start === start).sort((a, b) => a.columnStart - b.columnStart);
    if (slices.some((b) => failed.has(partName(b)))) continue;
    const { count } = slices[0];
    let lines: string;
    try {
      if (slices.flatMap((b) => b.columns).join() !== header.join()) throw new Error("columns do not match the schema");
      const parts = await Promise.all(slices.map(readPart));
      lines = parts[0].map((_, i) => toCsvLine(parts.flatMap((rows) => rows[i]))).join("");
    } catch (error) {
      errors.push(`${table.name}: rows ${start + 1}-${start + count} could not be merged. ${String(error)}`);
      continue;
    }
    if (written === 0) await writeFile(temporary, toCsvLine(header));
    await appendFile(temporary, lines);
    written += count;
    // Large runs would otherwise hold every row twice on disk until the end.
    await Promise.all(slices.map((b) => rm(partFile(b), { force: true })));
  }
  // Moved when complete, so nobody sees a half-written table.
  if (written > 0) await rename(temporary, path.join(versionDir(project, version), `${table.name}.csv`));
  return { written, errors };
}

export const removeParts = (project: string, version: string) => rm(partsDir(project, version), { recursive: true, force: true });
