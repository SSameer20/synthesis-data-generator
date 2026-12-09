import path from "node:path";
import readXlsxFile from "read-excel-file/node";
import { extractText, getDocumentProxy } from "unpdf";
import { parseCsv } from "./pipeline/files.js";

/** Keeps LLM input small: about 5,000 tokens per file. */
export const MAX_FILE_TEXT = 20_000;
const SAMPLE_ROWS = 5;
const SMALL_SHEET_ROWS = 30;

/** The file cannot be used; the message is safe to show to the user. */
export class AttachmentError extends Error {}

export interface ExtractedFile {
  text: string;
  /** The file was too long, so its end is missing. */
  truncated: boolean;
}

/** Turns an uploaded schema or sample file into text for the pipeline. */
export async function extractFile(name: string, content: Buffer): Promise<ExtractedFile> {
  const type = path.extname(name).toLowerCase();
  let text: string;
  try {
    text = await readContent(type, content);
  } catch (error) {
    if (error instanceof AttachmentError) throw error;
    throw new AttachmentError(`${name} could not be read. Is it a valid ${type.slice(1)} file?`);
  }
  text = text.replaceAll("\0", "").trim();
  if (!text) throw new AttachmentError(`${name} has no text in it.`);
  return { text: text.slice(0, MAX_FILE_TEXT), truncated: text.length > MAX_FILE_TEXT };
}

async function readContent(type: string, content: Buffer): Promise<string> {
  switch (type) {
    case ".txt":
      return content.toString("utf8");
    case ".json":
      return JSON.stringify(JSON.parse(content.toString("utf8").replace(/^﻿/, "")));
    case ".csv":
      return describeSheet(parseCsv(content.toString("utf8").replace(/^﻿/, "")));
    case ".xlsx": {
      const sheets = await readXlsxFile(content);
      return sheets
        .filter((s) => s.data.length > 0)
        .map((s) => {
          const rows = s.data.map((row) => row.map((cell) => (cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell ?? ""))));
          return `Sheet ${s.sheet}\n${describeSheet(rows)}`;
        })
        .join("\n\n");
    }
    case ".sql":
      return describeSql(content.toString("utf8").replace(/^\uFEFF/, ""));
    case ".pdf": {
      const { text } = await extractText(await getDocumentProxy(new Uint8Array(content)));
      return text.join("\n");
    }
    default:
      throw new AttachmentError("Use a json, csv, xlsx, sql, txt or pdf file.");
  }
}

const SQL_SAMPLE_INSERTS = 3;

/**
 * A .sql file: schema statements (CREATE, ALTER, indexes, comments on columns) are kept whole.
 * A data dump's INSERTs are cut to a few per table so the schema fits in the text limit.
 */
export function describeSql(sql: string): string {
  // Statements end at a semicolon outside quotes; -- and /* */ comments are dropped.
  const statements: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (quote) {
      current += c;
      if (c === quote) quote = sql[i + 1] === quote ? (current += sql[++i], quote) : null;
      continue;
    }
    if (c === "-" && sql[i + 1] === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      current += "\n";
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 1;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") quote = c;
    if (c === ";") {
      statements.push(current.trim());
      current = "";
      continue;
    }
    current += c;
  }
  if (current.trim()) statements.push(current.trim());

  const inserts = new Map<string, number>();
  const kept: string[] = [];
  for (const statement of statements.filter(Boolean)) {
    const insert = /^insert\s+(?:ignore\s+)?into\s+([`"\w.]+)/i.exec(statement);
    if (insert) {
      const table = insert[1].replace(/[`"]/g, "");
      const seen = (inserts.get(table) ?? 0) + 1;
      inserts.set(table, seen);
      if (seen <= SQL_SAMPLE_INSERTS) kept.push(statement.length > 1500 ? `${statement.slice(0, 1500)} …` : statement);
      continue;
    }
    // Session settings and transaction control say nothing about the schema.
    if (/^(set|begin|commit|start transaction|lock tables|unlock tables|use)\b/i.test(statement)) continue;
    kept.push(statement);
  }
  const dropped = [...inserts].filter(([, n]) => n > SQL_SAMPLE_INSERTS).map(([t, n]) => `${t}: first ${SQL_SAMPLE_INSERTS} of ${n} inserts`);
  return kept.map((s) => `${s};`).join("\n\n") + (dropped.length ? `\n\n(${dropped.join("; ")})` : "");
}

/** A sheet of sample data needs only a few rows; a sheet that lists columns is kept whole. */
function describeSheet([header = [], ...rows]: string[][]): string {
  const listsColumns = header.some((h) => /^(column|field|attribute|variable|table|data ?type|type)s?([ _]?name)?$/i.test(h.trim()));
  const keepAll = listsColumns || rows.length <= SMALL_SHEET_ROWS;
  const lines = [header, ...(keepAll ? rows : rows.slice(0, SAMPLE_ROWS))].map((row) => row.join(" | "));
  return lines.join("\n") + (keepAll ? "" : `\n(first ${SAMPLE_ROWS} of ${rows.length} rows)`);
}
