import { createHash, randomInt, randomUUID } from "node:crypto";
import path from "node:path";
import * as z from "zod";
import type { AskLlm } from "./llm.js";
import { checkCell, getTable, isCodeGenerated, type Column, type Dataset, type Table } from "./schema.js";
import { appendRows, readSchema, versionDir } from "./storage.js";

const CHUNK_ROWS = 100;
const ATTEMPTS = 6;

/** One generator's share of a table: rows `start` to `start + count - 1`. */
export interface Batch {
  project: string;
  version: string;
  table: string;
  start: number;
  count: number;
}

/** Values already used by unique columns, shared by all batches of a run. */
export type UsedValues = Map<string, Set<string>>;

const SYSTEM = `You generate realistic, varied synthetic table rows. Return "rows": one object per row, with every value written as a string.
Follow every column constraint and row rule. Use "" for null, only in nullable columns. Dates are YYYY-MM-DD, datetimes YYYY-MM-DDTHH:MM:SSZ, booleans true/false. Never use real people's data.`;

/** Generates one batch, appending each finished chunk to the table's CSV so a late failure keeps earlier rows. */
export async function generateBatch(
  ask: AskLlm,
  batch: Batch,
  used: UsedValues,
  onWritten: (rows: number) => void,
): Promise<void> {
  const dataset = await readSchema(batch.project, batch.version);
  const table = getTable(dataset, batch.table);
  const llmColumns = table.columns.filter((c) => !isCodeGenerated(c));

  const file = path.join(versionDir(batch.project, batch.version), `${table.name}.csv`);
  const header = table.columns.map((c) => c.name);

  for (let done = 0; done < batch.count; done += CHUNK_ROWS) {
    const count = Math.min(CHUNK_ROWS, batch.count - done);
    const content = llmColumns.length ? await generateChunk(ask, table, llmColumns, count, used) : [];
    const rows = Array.from({ length: count }, (_, i) =>
      table.columns.map((c) =>
        isCodeGenerated(c) ? codeValue(dataset, batch, c, batch.start + done + i) : content[i][llmColumns.indexOf(c)],
      ),
    );
    await appendRows(file, header, rows);
    onWritten(count);
  }
}

/** Asks for rows until `count` valid ones exist, reporting errors back to the model. */
async function generateChunk(ask: AskLlm, table: Table, columns: Column[], count: number, used: UsedValues) {
  // Named fields: with plain arrays the model often returned rows with missing cells.
  const rowsSchema = z.object({
    rows: z.array(z.object(Object.fromEntries(columns.map((c) => [c.name, z.string()])))),
  });
  const valid: string[][] = [];
  let problems: string[] = [];

  for (let attempt = 1; attempt <= ATTEMPTS && valid.length < count; attempt++) {
    // The 5% spare rows below replace invalid ones without another call.
    // Parallel calls share a prompt, so random initials push them towards different rows.
    const initials = Array.from({ length: 4 }, () => String.fromCharCode(65 + randomInt(26))).join(", ");
    const user = [
      `Table ${table.name}: ${table.description}`,
      `Columns:\n${columns.map(describeColumn).join("\n")}`,
      table.rules.length ? `Row rules:\n${table.rules.join("\n")}` : "",
      `Generate exactly ${Math.ceil((count - valid.length) * 1.05)} rows. If there are person or company names, favour ones starting with ${initials}; keep everything else natural and varied.`,
      problems.length ? `Avoid these earlier mistakes:\n${problems.slice(0, 10).join("\n")}` : "",
    ].filter(Boolean).join("\n\n");

    let rows: string[][];
    try {
      const reply = await ask(rowsSchema, SYSTEM, user);
      rows = reply.rows.map((row) => columns.map((c) => row[c.name]));
    } catch (error) {
      problems = [String(error).slice(0, 300)];
      continue;
    }
    problems = [];
    for (const row of rows) {
      if (valid.length === count) break;
      const problem = acceptRow(table, columns, row, used);
      if (problem) problems.push(problem);
      else valid.push(row);
    }
  }
  if (valid.length < count) {
    throw new Error(`${table.name}: only ${valid.length}/${count} valid rows after ${ATTEMPTS} attempts. ${problems[0] ?? ""}`);
  }
  return valid;
}

function describeColumn(c: Column): string {
  const { name, type, description, nullable, unique, allowedValues, pattern, min, max } = c;
  return JSON.stringify({ name, type, description, nullable, unique, allowedValues, pattern, min, max });
}

/** Validates a row and reserves its unique values. Returns the problem, or null if accepted. */
function acceptRow(table: Table, columns: Column[], row: string[], used: UsedValues): string | null {
  for (const [i, c] of columns.entries()) {
    const problem = checkCell(c, row[i]);
    if (problem) return `${c.name}: "${row[i].slice(0, 100)}" ${problem}`;
  }

  const claims: [Set<string>, string][] = [];
  for (const [i, c] of columns.entries()) {
    if (!c.unique || row[i] === "") continue;
    const key = `${table.name}.${c.name}`;
    const taken = used.get(key) ?? new Set<string>();
    used.set(key, taken);
    const value = makeUnique(c, row[i], taken);
    if (value === null) return `${c.name}: "${row[i].slice(0, 100)}" is already used`;
    row[i] = value;
    claims.push([taken, value]);
  }
  for (const [taken, value] of claims) taken.add(value);
  return null;
}

/** Keeps a free value, otherwise tries small edits that still satisfy the column rules. */
function makeUnique(c: Column, value: string, taken: Set<string>): string | null {
  if (!taken.has(value)) return value;
  for (let i = 0; i < 20; i++) {
    const suffix = String(randomInt(10, 1_000_000));
    const at = value.indexOf("@");
    const candidates = [
      at > 0 ? value.slice(0, at) + suffix + value.slice(at) : `${value} ${suffix}`,
      value.replace(/\d/g, () => String(randomInt(10))),
    ];
    const free = candidates.find((v) => !taken.has(v) && checkCell(c, v) === null);
    if (free) return free;
  }
  return null;
}

function codeValue(dataset: Dataset, batch: Batch, c: Column, index: number): string {
  if (c.primaryKey) return primaryKeyValue(dataset, batch, batch.table, index);
  if (c.references) {
    if (c.unique) return primaryKeyValue(dataset, batch, c.references, index);
    if (c.nullable && randomInt(10) === 0) return "";
    // A self reference points to an earlier row, so hierarchies have no loops.
    const selfReference = c.references === batch.table;
    if (selfReference && index === 0 && c.nullable) return "";
    const parents = selfReference ? Math.max(index, 1) : getTable(dataset, c.references).rows;
    return primaryKeyValue(dataset, batch, c.references, randomInt(parents));
  }
  if (c.type === "uuid") return randomUUID();
  return String(Number(c.min ?? 1) + index);
}

/** Depends only on the row index, so children can reference parents not generated yet. */
function primaryKeyValue(dataset: Dataset, batch: Batch, tableName: string, index: number): string {
  const type = getTable(dataset, tableName).columns.find((c) => c.primaryKey)!.type;
  if (type === "integer") return String(index + 1);
  if (type === "string") return `${tableName}_${String(index + 1).padStart(6, "0")}`;
  const h = createHash("sha256").update(`${batch.project}/${batch.version}/${tableName}/${index}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
