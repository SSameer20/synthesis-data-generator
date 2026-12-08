import { randomUUID } from "node:crypto";
import { access, appendFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { datasetSchema, type Dataset } from "./schema.js";

export const DATA_DIR = path.resolve(process.env.DATA_DIR ?? path.join(import.meta.dirname, "../../../data"));
const PROJECT_ID = /^project-[a-z0-9-]{1,64}$/;

function projectDir(project: string): string {
  // Project ids come from the API, so block path traversal here.
  if (!PROJECT_ID.test(project)) throw new Error("Invalid project id");
  return path.join(DATA_DIR, project);
}

export function versionDir(project: string, version: string): string {
  return path.join(projectDir(project), version);
}

export async function projectExists(project: string): Promise<boolean> {
  if (!PROJECT_ID.test(project)) return false;
  return access(path.join(projectDir(project), "schema.json")).then(() => true, () => false);
}

/** Reads a version's schema, or the project's latest one when no version is given. */
export async function readSchema(project: string, version = ""): Promise<Dataset> {
  return datasetSchema.parse(JSON.parse(await readFile(path.join(projectDir(project), version, "schema.json"), "utf8")));
}

/** Saves the schema into the next free version folder and as the project's latest. */
export async function createVersion(dataset: Dataset, project = `project-${randomUUID().slice(0, 8)}`) {
  const dir = projectDir(project);
  await mkdir(dir, { recursive: true });
  const versions = (await readdir(dir)).map((entry) => Number(/^v(\d+)$/.exec(entry)?.[1] ?? 0));
  const version = `v${Math.max(0, ...versions) + 1}`;
  // Not recursive: fails if a parallel run just claimed the same version.
  await mkdir(path.join(dir, version));
  const json = JSON.stringify(dataset, null, 2);
  await writeFile(path.join(dir, version, "schema.json"), json);
  await writeFile(path.join(dir, "schema.json"), json);
  return { project, version };
}

const toCsvLine = (cells: string[]) =>
  cells.map((c) => (/[",\r\n]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c)).join(",") + "\n";

const queues = new Map<string, Promise<void>>();

/** Appends rows, creating the file with a header first. Writes to one file are queued. */
export async function appendRows(file: string, header: string[], rows: string[][]): Promise<void> {
  const write = async () => {
    const exists = await access(file).then(() => true, () => false);
    await appendFile(file, (exists ? "" : toCsvLine(header)) + rows.map(toCsvLine).join(""));
  };
  const job = (queues.get(file) ?? Promise.resolve()).catch(() => {}).then(write);
  queues.set(file, job);
  try {
    await job;
  } finally {
    if (queues.get(file) === job) queues.delete(file);
  }
}
