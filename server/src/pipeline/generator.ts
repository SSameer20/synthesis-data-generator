import { createHash, randomInt, randomUUID } from "node:crypto";
import * as z from "zod";
import { isLocalModel } from "../settings.js";
import type { AskLlm } from "./llm.js";
import { writePart } from "./merger.js";
import { checkCell, getRange, getTable, isFreeText, isTextContext, type Column, type Dataset, type Table } from "./schema.js";
import { readSchema } from "./storage.js";
import { renderTemplate } from "./template.js";

/** Wider tables are split, so one LLM reply never has to hold hundreds of columns. */
export const BATCH_COLUMNS = 50;
/** Free-text rows the LLM writes per table. Larger tables reuse them. */
const textPoolRows = () => Number(process.env.TEXT_POOL_ROWS) || (isLocalModel() ? 15 : 50);
/** Tables this small (plans, categories) are written by the LLM: cheap, and their values must fit together. */
const SMALL_TABLE_ROWS = 20;
const POOL_ATTEMPTS = 3;
const YIELD_ROWS = 500;

/** One generator's share of a table: rows `start` to `start + count - 1` of `columns`. */
export interface Batch {
  project: string;
  version: string;
  table: string;
  start: number;
  count: number;
  /** Position of the first column in the table. */
  columnStart: number;
  columns: string[];
}

type Row = Record<string, string>;

/** What the columns of one row have in common. */
interface SharedRow {
  /** Template words, so a name and an email match. */
  words: Map<string, string>;
  /** Values that other columns must not be below. */
  cells: Map<string, string>;
  /** Column ranges still to be filled; the row is forgotten after the last one. */
  waiting: number;
}

/** Shared by all batches of one run. */
export interface RunCache {
  /** Free-text rows per table and column range, so parallel batches pay for one LLM call. */
  pools: Map<string, Promise<Row[]>>;
  /** Values already used by unique free-text columns. */
  used: Map<string, Set<string>>;
  /** With sample rows: how many rows each table will really have. */
  plannedRows?: Map<string, number>;
  /** Only for tables whose columns are split. */
  rows: Map<string, SharedRow>;
}

const SYSTEM = `Write realistic, varied synthetic data. Each row must make sense as a whole. Keep text short. Every value is a string; "" means null. No real people's data.`;

/** Generates one batch and saves it as a part for the merger. */
export async function generateBatch(ask: AskLlm, batch: Batch, cache: RunCache): Promise<void> {
  const dataset = await readSchema(batch.project, batch.version);
  const table = getTable(dataset, batch.table);
  const byName = new Map(table.columns.map((c) => [c.name, c]));
  const columns = batch.columns.map((name) => byName.get(name)!);
  const floors = new Set(table.columns.map((c) => c.notBefore));

  const poolKey = `${table.name}/${batch.columnStart}`;
  let pool = cache.pools.get(poolKey);
  if (!pool) {
    pool = createTextPool(ask, table, columns, cache.plannedRows?.get(table.name));
    cache.pools.set(poolKey, pool);
  }
  const texts = await pool;

  const createRow = (index: number): string[] => {
    // Use every pool row once before repeating.
    // No prototype, so a column named "constructor" starts out empty.
    const row: Row = Object.assign(Object.create(null), texts[index % texts.length]);
    const { words, cells } = sharedRow(cache, table, columns, index);
    const getCell = (c: Column): string => {
      const known = cells.get(c.name);
      if (known !== undefined) return known;
      // The notBefore column may belong to another generator, so whoever needs it first creates it.
      const value = row[c.name] ?? createValue(dataset, batch, c, index, () => (c.notBefore ? getCell(byName.get(c.notBefore)!) : ""), words);
      if (floors.has(c.name)) cells.set(c.name, value);
      return value;
    };
    return columns.map((c) => {
      const value = getCell(c);
      return c.unique && isFreeText(c) ? makeUnique(cache, `${table.name}.${c.name}`, value, index) : value;
    });
  };
  const rows: string[][] = [];
  for (let i = 0; i < batch.count; i++) {
    rows.push(createRow(batch.start + i));
    // Let the API answer while large batches are filled.
    if (i % YIELD_ROWS === YIELD_ROWS - 1) await new Promise((resolve) => setImmediate(resolve));
  }
  await writePart(batch, rows);
}

/** Generators that fill different columns of the same row get the same object. */
function sharedRow(cache: RunCache, table: Table, columns: Column[], index: number): SharedRow {
  if (columns.length === table.columns.length) return { words: new Map(), cells: new Map(), waiting: 0 };
  const key = `${table.name}/${index}`;
  const shared = cache.rows.get(key) ?? { words: new Map(), cells: new Map(), waiting: Math.ceil(table.columns.length / BATCH_COLUMNS) };
  if (--shared.waiting > 0) cache.rows.set(key, shared);
  else cache.rows.delete(key);
  return shared;
}

/** One LLM call for the free text in `ownColumns`, plus related categories and numbers so they fit together. */
async function createTextPool(ask: AskLlm, table: Table, ownColumns: Column[], plannedRows = table.rows): Promise<Row[]> {
  const columns = ownColumns.filter((c) => isFreeText(c) || isTextContext(c));
  if (columns.length === 0 || (plannedRows > SMALL_TABLE_ROWS && !columns.some(isFreeText))) return [];
  const schema = z.object({
    rows: z.array(z.object(Object.fromEntries(columns.map((c) => [c.name, z.string()])))),
  });
  const count = Math.min(textPoolRows(), table.rows);
  const lines = columns.map((c) => {
    const { min, max } = getRange(c);
    const rule = c.allowedValues ? ` (${c.allowedValues.join("|")})`
      : c.type === "json" ? " (a compact JSON object, one line)"
      : c.type === "xml" ? " (one small well-formed XML element, one line)"
      : c.type === "string" ? "" : ` (${c.type} ${min} to ${max})`;
    return `${c.name}: ${c.description}${rule}${c.nullable ? " (nullable)" : ""}`;
  });
  const others = table.columns.filter((c) => !ownColumns.includes(c)).map((c) => c.name);
  const context = others.length ? `Other columns, for context only: ${others.join(", ")}\n` : "";
  const user = `Table ${table.name}: ${table.description}\n${context}${lines.join("\n")}\nWrite ${count} rows.`;

  let problem = "";
  for (let attempt = 1; attempt <= POOL_ATTEMPTS; attempt++) {
    try {
      const { rows } = await ask(schema, SYSTEM, user);
      const valid = rows.filter((row) => columns.every((c) => checkCell(c, row[c.name]) === null));
      // A slightly short pool is fine; asking again would cost more than it adds.
      if (valid.length >= count / 2) return valid;
      problem = `only ${valid.length}/${count} valid rows`;
    } catch (error) {
      problem = String(error).slice(0, 300);
    }
  }
  throw new Error(`${table.name}: could not create text. ${problem}`);
}

function makeUnique(cache: RunCache, key: string, value: string, index: number): string {
  if (value === "") return value;
  const used = cache.used.get(key) ?? new Set<string>();
  cache.used.set(key, used);
  let result = value;
  for (let n = index + 1; used.has(result); n++) result = `${value} ${n}`;
  used.add(result);
  return result;
}

function createValue(dataset: Dataset, batch: Batch, c: Column, index: number, getFloor: () => string, words: Map<string, string>): string {
  if (c.primaryKey) return primaryKeyValue(dataset, batch, batch.table, index);
  if (c.references && c.unique) return primaryKeyValue(dataset, batch, c.references, index);
  if (c.nullable && randomInt(10) === 0) return "";
  if (c.references) {
    // A self reference points to an earlier row, so hierarchies have no loops.
    const selfReference = c.references === batch.table;
    if (selfReference && index === 0 && c.nullable) return "";
    const parents = selfReference ? Math.max(index, 1) : getTable(dataset, c.references).rows;
    return primaryKeyValue(dataset, batch, c.references, randomInt(parents));
  }
  if (c.type === "uuid") return randomUUID();
  if (c.type === "boolean") return String(randomInt(2) === 1);
  if (c.allowedValues) return pickCommonFirst(c.allowedValues);
  if (c.template) return renderTemplate(c.template, index, words);
  return rangedValue(c, index, getFloor());
}

/** Values are listed most common first: the second is picked half as often as the first, the third a third. */
function pickCommonFirst(values: string[]): string {
  let roll = Math.random() * values.reduce((sum, _, i) => sum + 1 / (i + 1), 0);
  return values.find((_, i) => (roll -= 1 / (i + 1)) < 0) ?? values[0];
}

/** A number or date between min and max, and not below `floor` when given. */
function rangedValue(c: Column, index: number, floor: string): string {
  const range = getRange(c);
  if (c.type === "integer" && c.unique) return String(range.min + index);
  const isDate = c.type === "date" || c.type === "datetime";
  const min = floor ? Math.max(range.min, isDate ? Date.parse(floor) : Number(floor)) : range.min;
  // Count in whole units (days, seconds, cents) so both ends are possible and rounding stays in range.
  const unit = { date: 86_400_000, datetime: 1000, decimal: 0.01 }[c.type as string] ?? 1;
  const steps = Math.floor((range.max - min) / unit + 1e-6);
  // Amounts lean towards the low end, as real prices do.
  const random = c.type === "decimal" ? Math.random() ** 2 : Math.random();
  const value = min + Math.floor(random * (steps + 1)) * unit;
  if (c.type === "date") return new Date(value).toISOString().slice(0, 10);
  if (c.type === "datetime") return new Date(value).toISOString().replace(/\.\d+Z$/, "Z");
  return c.type === "decimal" ? value.toFixed(2) : String(value);
}

/** Depends only on the row index, so children can reference parents not generated yet. */
function primaryKeyValue(dataset: Dataset, batch: Batch, tableName: string, index: number): string {
  const type = getTable(dataset, tableName).columns.find((c) => c.primaryKey)!.type;
  if (type === "integer") return String(index + 1);
  if (type === "string") return `${tableName}_${String(index + 1).padStart(6, "0")}`;
  const h = createHash("sha256").update(`${batch.project}/${batch.version}/${tableName}/${index}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
