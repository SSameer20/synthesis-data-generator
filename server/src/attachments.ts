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
    case ".pdf": {
      const { text } = await extractText(await getDocumentProxy(new Uint8Array(content)));
      return text.join("\n");
    }
    default:
      throw new AttachmentError("Use a json, csv, xlsx, txt or pdf file.");
  }
}

/** A sheet of sample data needs only a few rows; a sheet that lists columns is kept whole. */
function describeSheet([header = [], ...rows]: string[][]): string {
  const listsColumns = header.some((h) => /^(column|field|attribute|variable|table|data ?type|type)s?([ _]?name)?$/i.test(h.trim()));
  const keepAll = listsColumns || rows.length <= SMALL_SHEET_ROWS;
  const lines = [header, ...(keepAll ? rows : rows.slice(0, SAMPLE_ROWS))].map((row) => row.join(" | "));
  return lines.join("\n") + (keepAll ? "" : `\n(first ${SAMPLE_ROWS} of ${rows.length} rows)`);
}
