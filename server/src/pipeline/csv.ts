import { closeSync, createReadStream, openSync, readSync } from "node:fs";
import { open, stat } from "node:fs/promises";

/** Handles quoted cells that contain commas, quotes or line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  if (!text.includes('"') && !text.includes("\r")) {
    // Nothing quoted, as in most generated files: splitting is several times faster than the regex.
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    for (const line of lines) rows.push(line.split(","));
    return rows;
  }
  let row: string[] = [];
  for (const [, quoted, plain, end] of text.matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/g)) {
    // The regex matches once more, empty, after the final line break.
    if (end === "" && row.length === 0 && !quoted && !plain) break;
    row.push(quoted?.replaceAll('""', '"') ?? plain);
    if (end === ",") continue;
    rows.push(row);
    row = [];
    if (end === "") break;
  }
  return rows;
}

/** One index entry per this many rows: 1 million rows take about 125 KB. */
const STRIDE = 64;
const CHUNK = 1 << 20;
const MAX_INDEXES = 64;
const QUOTE = 34;
const LINE_BREAK = 10;

/** Where rows start in a CSV file, so any page is read without the rows before it. */
export interface CsvIndex {
  file: string;
  size: number;
  mtimeMs: number;
  columns: string[];
  /** Data rows, without the header. */
  rows: number;
  /** Byte position of data rows 0, 64, 128 and so on. */
  offsets: Float64Array;
}

/** Calls `onEnd` with the position after each row in `chunk`. Line breaks inside quotes do not end a row. */
function eachRowEnd(chunk: Buffer, state: { quoted: boolean }, onEnd: (position: number) => void) {
  if (!state.quoted && !chunk.includes(QUOTE)) {
    for (let i = chunk.indexOf(LINE_BREAK); i >= 0; i = chunk.indexOf(LINE_BREAK, i + 1)) onEnd(i + 1);
    return;
  }
  for (let i = 0; i < chunk.length; i++) {
    if (chunk[i] === QUOTE) state.quoted = !state.quoted; // "" toggles twice, so escaped quotes cancel out
    else if (chunk[i] === LINE_BREAK && !state.quoted) onEnd(i + 1);
  }
}

async function buildIndex(file: string, size: number, mtimeMs: number): Promise<CsvIndex> {
  const offsets: number[] = [];
  const state = { quoted: false };
  let position = 0;
  let ended = 0;
  let lastEnd = 0;
  // `end`, so rows appended meanwhile do not leave the index half updated.
  if (size > 0) for await (const chunk of createReadStream(file, { highWaterMark: CHUNK, end: size - 1 }) as AsyncIterable<Buffer>) {
    eachRowEnd(chunk, state, (end) => {
      lastEnd = position + end;
      if (ended++ % STRIDE === 0) offsets.push(lastEnd); // the header ends first, so data row 0 starts here
    });
    position += chunk.length;
  }
  if (lastEnd < size) ended++; // no line break after the last row
  if (!offsets.length) offsets.push(size);
  const index: CsvIndex = { file, size, mtimeMs, columns: [], rows: Math.max(0, ended - 1), offsets: Float64Array.from(offsets) };
  const [columns = []] = parseCsv(await readBytes(file, 0, offsets[0]));
  return { ...index, columns };
}

const indexes = new Map<string, Promise<CsvIndex>>();

/** The file's index, built on first use and again when the file changes. Throws ENOENT when it is missing. */
export async function getCsvIndex(file: string): Promise<CsvIndex> {
  const { size, mtimeMs } = await stat(file);
  const known = indexes.get(file);
  if (known) {
    const index = await known.catch(() => null);
    if (index?.size === size && index.mtimeMs === mtimeMs) {
      indexes.delete(file); // moves it to the end: the first entry is the least recently used
      indexes.set(file, known);
      return index;
    }
  }
  const building = buildIndex(file, size, mtimeMs);
  building.catch(() => indexes.get(file) === building && indexes.delete(file));
  indexes.set(file, building);
  if (indexes.size > MAX_INDEXES) indexes.delete(indexes.keys().next().value!);
  return building;
}

async function readBytes(file: string, start: number, end: number): Promise<string> {
  if (end <= start) return "";
  const handle = await open(file);
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.allocUnsafe(end - start), 0, end - start, start);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Byte range that holds rows `start` to `end - 1`, in whole index blocks. */
const blockRange = (index: CsvIndex, start: number, end: number): [number, number] =>
  [index.offsets[Math.floor(start / STRIDE)] ?? index.size, index.offsets[Math.ceil(end / STRIDE)] ?? index.size];

/** Reads `count` data rows from row `start` (from 0), without touching the rest of the file. */
export async function readRows(index: CsvIndex, start: number, count: number): Promise<string[][]> {
  const end = Math.min(start + count, index.rows);
  if (start >= end) return [];
  const skip = start % STRIDE;
  return parseCsv(await readBytes(index.file, ...blockRange(index, start, end))).slice(skip, skip + end - start);
}

/** Reads rows by number, in the given order. Neighbours share one read. */
export async function readRowsAt(index: CsvIndex, numbers: ArrayLike<number>): Promise<string[][]> {
  const blocks = new Map<number, string[][]>();
  const rows: string[][] = [];
  for (const n of Array.from(numbers)) {
    const block = Math.floor(n / STRIDE);
    if (!blocks.has(block)) blocks.set(block, await readRows(index, block * STRIDE, STRIDE));
    rows.push(blocks.get(block)![n % STRIDE]);
  }
  return rows;
}

/** The data rows as text, about 1 MB of whole rows at a time, so memory does not grow with the file. */
export async function* readChunks(index: CsvIndex, signal?: AbortSignal): AsyncGenerator<string> {
  const state = { quoted: false };
  let carry: Buffer[] = [];
  if (index.offsets[0] >= index.size) return;
  for await (const chunk of createReadStream(index.file, { start: index.offsets[0], end: index.size - 1, highWaterMark: CHUNK, signal }) as AsyncIterable<Buffer>) {
    let last = 0;
    eachRowEnd(chunk, state, (end) => (last = end));
    if (last === 0) {
      carry.push(chunk);
      continue;
    }
    yield Buffer.concat([...carry, chunk.subarray(0, last)]).toString("utf8");
    carry = [chunk.subarray(last)];
  }
  const rest = Buffer.concat(carry);
  if (rest.length) yield rest.toString("utf8");
}

/** Numbers of the rows that pass `test`, from one pass over the file. */
export async function findRows(index: CsvIndex, test: (row: string[]) => boolean, signal?: AbortSignal): Promise<Uint32Array> {
  const found: number[] = [];
  let n = 0;
  for await (const text of readChunks(index, signal)) {
    for (const row of parseCsv(text)) {
      if (test(row)) found.push(n);
      n++;
    }
  }
  return Uint32Array.from(found);
}

/** Numbers of the rows with a cell that contains `search`, ignoring case. */
async function searchRows(index: CsvIndex, search: string, signal?: AbortSignal): Promise<Uint32Array> {
  const needle = search.toLowerCase();
  const hit = (row: string[]) => row.some((cell) => cell.toLowerCase().includes(needle));
  // Escaped quotes and line breaks look different in the file than in a cell, so only then every row is parsed.
  if (/["\r\n]/.test(needle)) return findRows(index, hit, signal);
  const found: number[] = [];
  let n = 0;
  for await (const text of readChunks(index, signal)) {
    if (text.includes('"')) {
      for (const row of parseCsv(text)) {
        if (hit(row)) found.push(n);
        n++;
      }
      continue;
    }
    // Most lines do not match: look at the raw text first and split only the ones that do.
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    if (text.toLowerCase().includes(needle)) {
      for (const [i, line] of lines.entries()) if (line.toLowerCase().includes(needle) && hit(line.split(","))) found.push(n + i);
    }
    n += lines.length;
  }
  return Uint32Array.from(found);
}

const MAX_SEARCHES = 4;
const searches = new Map<string, Uint32Array>();

/** One page of a CSV, optionally only of rows that contain `search`. Later pages of a search reuse its result. */
export async function readCsvPage(file: string, page: number, pageSize: number, search: string, signal?: AbortSignal) {
  const index = await getCsvIndex(file);
  const { columns } = index;
  const start = (page - 1) * pageSize;
  if (!search) return { columns, rows: await readRows(index, start, pageSize), totalRows: index.rows };
  const key = JSON.stringify([file, index.mtimeMs, index.size, search.toLowerCase()]);
  const found = searches.get(key) ?? (await searchRows(index, search, signal));
  searches.delete(key);
  searches.set(key, found);
  if (searches.size > MAX_SEARCHES) searches.delete(searches.keys().next().value!);
  return { columns, rows: await readRowsAt(index, found.subarray(start, start + pageSize)), totalRows: found.length };
}

/** Rows by position. A plain array of rows is one too. */
export interface Rows {
  readonly length: number;
  at(i: number): string[] | undefined;
}

const WINDOW = STRIDE * 16;
/** More than the number of load workers, so each keeps its place. */
const MAX_WINDOWS = 8;

/**
 * Rows of a file too large for memory, read in windows when needed. Synchronous, because a window is a small
 * read. `order` gives the position of each wanted column, or -1 when the file does not have it.
 */
export class FileRows implements Rows {
  private windows = new Map<number, string[][]>();

  constructor(private index: CsvIndex, private order: number[]) {}

  get length() {
    return this.index.rows;
  }

  at(i: number): string[] | undefined {
    if (i < 0 || i >= this.length) return undefined;
    const number = Math.floor(i / WINDOW);
    let rows = this.windows.get(number);
    if (!rows) {
      rows = this.read(number * WINDOW);
      this.windows.set(number, rows);
      if (this.windows.size > MAX_WINDOWS) this.windows.delete(this.windows.keys().next().value!);
    }
    return rows[i % WINDOW];
  }

  private read(start: number): string[][] {
    const [from, to] = blockRange(this.index, start, Math.min(start + WINDOW, this.length));
    const buffer = Buffer.allocUnsafe(to - from);
    const fd = openSync(this.index.file, "r");
    try {
      const bytes = readSync(fd, buffer, 0, buffer.length, from);
      return parseCsv(buffer.toString("utf8", 0, bytes)).map((r) => this.order.map((c) => (c < 0 ? "" : (r[c] ?? ""))));
    } finally {
      closeSync(fd);
    }
  }
}

/** Up to `max` rows from evenly spread parts of the table, for estimates. */
export function sampleRows(rows: Rows, max = 10_000): string[][] {
  if (rows.length <= max) return Array.from({ length: rows.length }, (_, i) => rows.at(i)!);
  const part = 500;
  const parts = Math.floor(max / part);
  return Array.from({ length: parts * part }, (_, i) => rows.at(Math.floor(((rows.length - part) * Math.floor(i / part)) / (parts - 1)) + (i % part))!);
}

const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Calls `each` for the given rows, letting other requests run in between. */
export async function eachRow(rows: Rows, numbers: ArrayLike<number> | null, each: (row: string[], i: number) => void): Promise<void> {
  const count = numbers?.length ?? rows.length;
  for (let n = 0; n < count; n++) {
    const i = numbers ? numbers[n] : n;
    each(rows.at(i)!, i);
    if (n % 5000 === 4999) await pause();
  }
}
