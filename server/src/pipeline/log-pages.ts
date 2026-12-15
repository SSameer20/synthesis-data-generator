import { open, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";

/** Where each line of a log starts, and its token totals. Grows with the file instead of being built again. */
interface LogIndex {
  inode: number;
  /** Bytes read so far, up to the last complete line. */
  size: number;
  starts: number[];
  inputTokens: number;
  outputTokens: number;
}

const MAX_INDEXES = 32;
const LINE_BREAK = 10;
const indexes = new Map<string, Promise<LogIndex>>();

function parseLine(line: string): Record<string, any> {
  try {
    return JSON.parse(line);
  } catch {
    // One damaged line must not hide the others.
    return { time: "", runId: "", agent: "", event: "Unreadable line", data: { error: line.slice(0, 500) } };
  }
}

async function extend(file: string, old: LogIndex | null): Promise<LogIndex> {
  const { size, ino } = await stat(file);
  // Logs only grow. A smaller or different file was replaced, for example by a new project with the same name.
  const index: LogIndex = old && old.inode === ino && old.size <= size ? { ...old, starts: old.size === size ? old.starts : [...old.starts] } : { inode: ino, size: 0, starts: [], inputTokens: 0, outputTokens: 0 };
  if (index.size === size) return index;
  let carry: Buffer[] = [];
  let position = index.size;
  for await (const chunk of createReadStream(file, { start: index.size, end: size - 1, highWaterMark: 1 << 20 }) as AsyncIterable<Buffer>) {
    let from = 0;
    for (let i = chunk.indexOf(LINE_BREAK); i >= 0; i = chunk.indexOf(LINE_BREAK, from)) {
      const { data } = parseLine(Buffer.concat([...carry, chunk.subarray(from, i)]).toString("utf8"));
      index.starts.push(index.size);
      index.inputTokens += Number(data?.inputTokens) || 0;
      index.outputTokens += Number(data?.outputTokens) || 0;
      carry = [];
      from = i + 1;
      index.size = position + from;
    }
    carry.push(chunk.subarray(from));
    position += chunk.length;
  }
  return index;
}

/** One page of a log, newest entries first, without reading the rest of the file again. */
export async function readLogPage(file: string, page: number, pageSize: number) {
  // After the running one, so two requests never extend the same index.
  const previous = indexes.get(file);
  const building = (previous ?? Promise.resolve(null)).catch(() => null).then((old) => extend(file, old));
  indexes.delete(file);
  indexes.set(file, building);
  building.catch(() => indexes.get(file) === building && indexes.delete(file));
  if (indexes.size > MAX_INDEXES) indexes.delete(indexes.keys().next().value!);
  const { starts, size, inputTokens, outputTokens } = await building;

  const end = Math.max(0, starts.length - (page - 1) * pageSize);
  const start = Math.max(0, end - pageSize);
  const totals = { totalRows: starts.length, inputTokens, outputTokens, page, pageSize };
  if (start === end) return { ...totals, entries: [] };
  const from = starts[start];
  const handle = await open(file);
  try {
    const length = (starts[end] ?? size) - from;
    const { buffer, bytesRead } = await handle.read(Buffer.allocUnsafe(length), 0, length, from);
    const lines = buffer.toString("utf8", 0, bytesRead).split("\n").slice(0, end - start);
    // `position` in the file stays the same when lines are added.
    return { ...totals, entries: lines.map((line, i) => ({ ...parseLine(line), position: start + i })).reverse() };
  } finally {
    await handle.close();
  }
}
