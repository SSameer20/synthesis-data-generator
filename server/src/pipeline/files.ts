import { readdir } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "./storage.js";

export { parseCsv, readCsvPage } from "./csv.js";

export interface FileNode {
  name: string;
  /** Path inside the data folder, with forward slashes. */
  path: string;
  children?: FileNode[];
}

// The only files the pipeline writes. Being this strict also blocks path traversal.
const DATA_FILE = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,63}\/(v\d+\/)?[A-Za-z][A-Za-z0-9_]*\.(csv|json|jsonl)$/;

/** Absolute path of a data file, or null when the path is not one. */
export function resolveDataFile(file: unknown): string | null {
  return typeof file === "string" && DATA_FILE.test(file) ? path.join(DATA_DIR, file) : null;
}

/** Folders first, then files, each in natural order (v2 before v10). */
export async function listFiles(folder = ""): Promise<FileNode[]> {
  const entries = await readdir(path.join(DATA_DIR, folder), { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return []; // nothing generated yet
    throw error;
  });
  return Promise.all(
    entries
      // Top-level files, such as conversation.json, are not part of a project.
      .filter((e) => !e.name.startsWith(".") && (folder || e.isDirectory()))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, "en", { numeric: true }))
      .map(async (e) => {
        const child = folder ? `${folder}/${e.name}` : e.name;
        return { name: e.name, path: child, ...(e.isDirectory() && { children: await listFiles(child) }) };
      }),
  );
}
