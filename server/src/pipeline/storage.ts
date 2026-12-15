import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { datasetSchema, type Dataset } from "./schema.js";

export const DATA_DIR = path.resolve(process.env.DATA_DIR ?? path.join(import.meta.dirname, "../../../data"));
const PROJECT_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9 _-]{0,62}[A-Za-z0-9_-])?$/;

export const isProjectName = (name: unknown): name is string => typeof name === "string" && PROJECT_NAME.test(name);

export function projectDir(project: string): string {
  // Project names come from the API, so block path traversal here.
  if (!isProjectName(project)) throw new Error("Invalid project name");
  return path.join(DATA_DIR, project);
}

export function versionDir(project: string, version: string): string {
  return path.join(projectDir(project), version);
}

async function listProjects(): Promise<string[]> {
  return readdir(DATA_DIR).catch((error) => {
    if (error.code === "ENOENT") return []; // nothing generated yet
    throw error;
  });
}

export async function projectExists(project: unknown): Promise<boolean> {
  return isProjectName(project) && (await listProjects()).includes(project);
}

/** Creates the folder. With a name, adds -2, -3 and so on when it is taken, ignoring case as macOS and Windows do. */
export async function createProject(name?: string): Promise<string> {
  if (!name || !isProjectName(name)) {
    const project = `project-${randomUUID().slice(0, 8)}`;
    await mkdir(projectDir(project), { recursive: true });
    return project;
  }
  await mkdir(DATA_DIR, { recursive: true });
  const taken = new Set((await listProjects()).map((p) => p.toLowerCase()));
  for (let i = 1; ; i++) {
    const project = i === 1 ? name : `${name.slice(0, 60)}-${i}`;
    if (taken.has(project.toLowerCase())) continue;
    try {
      await mkdir(projectDir(project)); // not recursive, so a parallel request cannot get the same folder
      return project;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

/** Removes the project folder with its data, logs and memory. */
export async function deleteProject(project: string): Promise<void> {
  await rm(projectDir(project), { recursive: true, force: true });
}

/** Renames the folder. Returns false if another project has that name, ignoring case as macOS and Windows do. */
export async function renameProject(from: string, to: string): Promise<boolean> {
  const taken = (await listProjects()).some((p) => p !== from && p.toLowerCase() === to.toLowerCase());
  if (taken) return false;
  await rename(projectDir(from), projectDir(to));
  return true;
}

export async function readSchema(project: string, version: string): Promise<Dataset> {
  return datasetSchema.parse(JSON.parse(await readFile(path.join(versionDir(project, version), "schema.json"), "utf8")));
}

/** The project's latest schema, or undefined before its first version. */
export async function readLatestSchema(project: string): Promise<Dataset | undefined> {
  const exists = await access(path.join(projectDir(project), "schema.json")).then(() => true, () => false);
  return exists ? readSchema(project, "") : undefined;
}

/** Saves the schema into the next free version folder and as the project's latest. */
export async function createVersion(dataset: Dataset, project: string): Promise<string> {
  const dir = projectDir(project);
  const versions = (await readdir(dir)).map((entry) => Number(/^v(\d+)$/.exec(entry)?.[1] ?? 0));
  const version = `v${Math.max(0, ...versions) + 1}`;
  await mkdir(path.join(dir, version));
  const json = JSON.stringify(dataset, null, 2);
  await writeFile(path.join(dir, version, "schema.json"), json);
  await writeFile(path.join(dir, "schema.json"), json);
  return version;
}

/** Folder of a guided chat's sample rows while they are made. The dot hides it from the dashboard. */
export const SAMPLE = ".sample";

export async function createSample(dataset: Dataset, project: string): Promise<string> {
  await removeSample(project);
  await mkdir(versionDir(project, SAMPLE));
  await writeFile(path.join(versionDir(project, SAMPLE), "schema.json"), JSON.stringify(dataset));
  return SAMPLE;
}

export const removeSample = (project: string) => rm(versionDir(project, SAMPLE), { recursive: true, force: true });

export const toCsvLine = (cells: string[]) =>
  cells.map((c) => (/[",\r\n]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c)).join(",") + "\n";
