import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { askModel, type AskLlm } from "../pipeline/llm.js";
import { createLog, withLog, type LogEntry } from "../pipeline/log.js";
import { DATA_DIR, projectDir } from "../pipeline/storage.js";
import { checkCapacity, formatBytes, type CapacityCheck } from "./capacity.js";
import { connect, friendly } from "./database.js";
import { runEtl, type BatchInfo, type TableProgress, type ToolName } from "./etl-agent.js";
import { inspectTarget, planSchema } from "./sql-agent.js";
import { readSource } from "./source.js";
import { ensureDatabase, getTarget } from "./targets.js";

const WORKERS = 4;
/** Single-row retries can fail many times; the rest is in logs.jsonl. */
const MAX_SHOWN_FAILURES = 20;

export interface ExportActivity {
  time: string;
  agent: string;
  event: string;
  tool?: string;
  params?: Record<string, unknown>;
  tokens?: number;
  durationMs?: number;
  error?: string;
}

export interface ExportJob {
  /** Also the run id in the project's logs.jsonl. */
  id: string;
  /** Shown in Jobs and in @ tags. Defaults to "<project> <version>". */
  name: string;
  project: string;
  version: string;
  target: { label: string; database: string; dialect: string };
  status: "running" | "done" | "partial" | "failed";
  step?: ToolName;
  startedAt: string;
  finishedAt?: string;
  tables: TableProgress[];
  /** Every insert batch with its tries, retries and errors. */
  batches: BatchInfo[];
  issues: string[];
  error?: string;
  /** Expected storage vs what the target has left, from the SQL agent's check_capacity. */
  capacity?: CapacityCheck;
  activity: ExportActivity[];
}

const FILE = path.join(DATA_DIR, "exports.json");
const jobs = new Map<string, ExportJob>();

if (existsSync(FILE)) {
  for (const job of JSON.parse(readFileSync(FILE, "utf8")) as ExportJob[]) {
    job.batches ??= []; // saved before batches were tracked
    job.name ??= `${job.project} ${job.version}`; // saved before jobs had names
    if (job.target.label.includes("://")) job.target.label = job.target.database; // saved before connections had names
    if (job.status === "running") Object.assign(job, { status: "failed", error: "The server restarted during this export. Start it again.", finishedAt: new Date().toISOString() });
    jobs.set(job.id, job);
  }
}

let saveTimer: NodeJS.Timeout | undefined;
/** Batch updates come fast; write at most a few times a second. */
function saveSoon() {
  saveTimer ??= setTimeout(() => {
    saveTimer = undefined;
    save();
  }, 300);
}

function save() {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(`${FILE}.tmp`, JSON.stringify([...jobs.values()], null, 2));
  renameSync(`${FILE}.tmp`, FILE);
}

export const getExport = (id: string) => jobs.get(id);

export const listExports = (project: string) =>
  [...jobs.values()].filter((j) => j.project === project).sort((a, b) => b.startedAt.localeCompare(a.startedAt));

export const isExporting = (project: string) => [...jobs.values()].some((j) => j.project === project && j.status === "running");

/** Keeps history after a rename. */
export function renameInExports(from: string, to: string) {
  for (const job of jobs.values()) if (job.project === from) job.project = to;
  save();
}

export function removeExports(project: string) {
  for (const [id, job] of jobs) if (job.project === project && job.status !== "running") jobs.delete(id);
  save();
}

/** The highest vN folder that has a schema, or undefined. */
export async function latestVersion(project: string): Promise<string | undefined> {
  const entries = await readdir(projectDir(project)).catch(() => [] as string[]);
  const versions = entries.map((e) => Number(/^v(\d+)$/.exec(e)?.[1] ?? 0)).filter(Boolean);
  for (const n of versions.sort((a, b) => b - a)) {
    if (existsSync(path.join(projectDir(project), `v${n}`, "schema.json"))) return `v${n}`;
  }
  return undefined;
}

export class ExportError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/** Starts the ETL agent in the background. Poll getExport until the status is not "running". */
export async function startExport(project: string, version: string | undefined, ask: AskLlm = askModel): Promise<ExportJob> {
  const target = getTarget(project);
  if (!target) throw new ExportError("Add a target database for this project first.");
  if (target.isSource) throw new ExportError(`${target.database} is a database whose schema was read as a reference. Pick a new target database for the test data.`);
  const chosen = version ?? (await latestVersion(project));
  if (!chosen || !existsSync(path.join(projectDir(project), chosen, "schema.json"))) throw new ExportError("This project has no version to export.", 404);
  // Checked after the awaits, then registered without awaiting, so two clicks cannot both start.
  if (isExporting(project)) throw new ExportError("This project is already exporting. Wait for it to finish.", 409);
  const job: ExportJob = {
    id: randomUUID(),
    name: `${project} ${chosen}`,
    project,
    version: chosen,
    target: { label: target.label, database: target.database, dialect: target.dialect },
    status: "running",
    startedAt: new Date().toISOString(),
    tables: [],
    batches: [],
    issues: [],
    activity: [],
  };
  jobs.set(job.id, job);
  save();
  void run(job, target.url, target.database, ask);
  return job;
}

async function run(job: ExportJob, url: string, database: string, ask: AskLlm) {
  const log = createLog(job.project, job.id, (entry) => addActivity(job, entry));
  log("etl", "Export started", { tool: "start_export", params: { version: job.version, target: job.target.label } });
  let db;
  try {
    const source = await readSource(job.project, job.version);
    // The target database may have been dropped since the last export: create it again first.
    const started = Date.now();
    const created = await ensureDatabase(url, database);
    log("sql", created ? `Database ${database} was missing; created it.` : `Database ${database} exists.`, { tool: "ensure_database", params: { database, created }, durationMs: Date.now() - started });
    db = await connect(url, WORKERS);
    const result = await runEtl(db, source, withLog(ask, log, "etl"), log, {
      onStep: (step) => {
        job.step = step;
        save();
      },
      onTables: (tables) => {
        job.tables = tables;
        saveSoon();
      },
      onBatches: (batches) => {
        job.batches = batches;
        saveSoon();
      },
      onCapacity: (capacity) => {
        job.capacity = capacity;
        save();
      },
    });
    Object.assign(job, { status: result.ok && !result.issues.length ? "done" : "partial", tables: result.tables, issues: result.issues });
    log("etl", "Export finished", { status: job.status, issues: result.issues });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    Object.assign(job, { status: "failed", error: message });
    log("etl", "Export failed", { error: message });
  } finally {
    await db?.close().catch(() => {});
    job.finishedAt = new Date().toISOString();
    job.step = undefined;
    save();
  }
}

/** Tool and LLM calls, without the per-batch lines (those are in logs.jsonl). */
function addActivity(job: ExportJob, { time, agent, event, data }: LogEntry) {
  const isLlm = event.startsWith("LLM call");
  if (data.tool === "insert_batch" && (!data.error || job.activity.filter((a) => a.tool === "insert_batch").length >= MAX_SHOWN_FAILURES)) return;
  if (!isLlm && !data.tool && !event.startsWith("Decision")) return;
  job.activity.push({
    time, agent, event,
    tool: data.tool as string | undefined,
    params: (data.params as Record<string, unknown> | undefined) ?? (data.reason ? { reason: data.reason } : undefined),
    tokens: isLlm ? Number(data.inputTokens ?? 0) + Number(data.outputTokens ?? 0) : undefined,
    durationMs: data.durationMs as number | undefined,
    error: data.error as string | undefined,
  });
}

/** Every export, newest first, without the long lists. */
export const listAllExports = () =>
  [...jobs.values()]
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .map(({ batches, activity, tables, ...job }) => ({
      ...job,
      rows: tables.reduce((n, t) => n + t.loadedRows, 0),
      totalRows: tables.reduce((n, t) => n + t.validRows, 0),
      batchCount: batches.filter((b) => b.status !== "split").length,
      failedBatches: batches.filter((b) => b.status === "failed").length,
      retriedBatches: batches.filter((b) => b.attempts > 1 || b.parent).length,
    }));

export function renameExport(id: string, name: string): boolean {
  const job = jobs.get(id);
  if (!job) return false;
  job.name = name;
  save();
  return true;
}

const MAX_CONTEXT_BATCHES = 10;

/** A tagged job as text for the agents: what was loaded where, what went wrong. No connection strings. */
export function describeExport(id: string): string | undefined {
  const job = jobs.get(id);
  if (!job) return undefined;
  const took = job.finishedAt ? `${Math.round((Date.parse(job.finishedAt) - Date.parse(job.startedAt)) / 1000)} s` : "still running";
  const problems = job.batches.filter((b) => b.status === "failed" || b.status === "split" || b.attempts > 1);
  const tools = [...new Set(job.activity.flatMap((a) => (a.tool && a.tool !== "insert_batch" ? [`${a.tool}${a.error ? " (failed)" : ""}`] : [])))];
  return [
    `Export job "${job.name}": project ${job.project} ${job.version} into database ${job.target.database} (${job.target.dialect}). Status ${job.status}${job.step ? `, now at ${job.step}` : ""}. Started ${job.startedAt}, took ${took}.`,
    job.error && `Error: ${job.error}`,
    job.tables.length > 0 && `Tables (source rows, valid, loaded, in target, schema action, check):\n${job.tables.map((t) => `- ${t.name}: ${t.sourceRows}, ${t.validRows}, ${t.loadedRows}, ${t.targetRows ?? "?"}, ${t.action ?? "?"}, ${t.status}`).join("\n")}`,
    job.capacity && `Storage (SQL agent capacity check): ${job.capacity.summary}`,
    `Batches: ${job.batches.length} (${job.batches.filter((b) => b.status === "done").length} done, ${job.batches.filter((b) => b.status === "failed").length} failed, ${job.batches.filter((b) => b.status === "split").length} split for retry).`,
    problems.length > 0 && `Batches that failed or were retried:\n${problems.slice(0, MAX_CONTEXT_BATCHES).map((b) => `- ${b.id} ${b.table} rows ${b.firstRow}-${b.lastRow}, ${b.attempts} tries, ${b.status}${b.error ? `: ${b.error}` : ""}`).join("\n")}${problems.length > MAX_CONTEXT_BATCHES ? `\n(${problems.length - MAX_CONTEXT_BATCHES} more)` : ""}`,
    job.issues.length > 0 && `Issues:\n${job.issues.map((i) => `- ${i}`).join("\n")}`,
    tools.length > 0 && `Agent steps in order: ${tools.join(" > ")}`,
  ].filter(Boolean).join("\n");
}

/**
 * The SQL agent's capacity check without loading anything: expected storage for a version vs what the
 * project's target has left. Reads the target, changes nothing.
 */
export async function previewCapacity(project: string, version?: string): Promise<CapacityCheck & { version: string; target: string }> {
  const target = getTarget(project);
  if (!target) throw new ExportError("Add a target database for this project first.");
  const chosen = version ?? (await latestVersion(project));
  if (!chosen || !existsSync(path.join(projectDir(project), chosen, "schema.json"))) throw new ExportError("This project has no version to export.", 404);
  const source = await readSource(project, chosen);
  // A dropped target is created again, as the export would do.
  await ensureDatabase(target.url, target.database).catch((error: Error) => {
    throw new ExportError(error.message);
  });
  const db = await connect(target.url).catch((error: Error) => {
    throw new ExportError(error.message);
  });
  try {
    const plan = planSchema(db, source.dataset, await inspectTarget(db, source.dataset));
    return { ...(await checkCapacity(db, source, plan)), version: chosen, target: target.label };
  } catch (error) {
    throw new ExportError(friendly(error).message);
  } finally {
    await db.close().catch(() => {});
  }
}

/** A capacity check as text for the chat. */
export function describeCapacity(c: CapacityCheck & { version: string; target: string }): string {
  return [
    `Capacity check by the SQL agent for ${c.version} into ${c.target}: ${c.summary}`,
    `Expected storage ${formatBytes(c.expectedBytes)}; available ${c.availableBytes === undefined ? `unknown (${c.measuredBy})` : `${formatBytes(c.availableBytes)} (${c.measuredBy})`}; target database now ${formatBytes(c.databaseBytes)}; space freed by replaced tables ${formatBytes(c.freedBytes)}.`,
    `Per table (rows, estimated size):\n${c.tables.map((t) => `- ${t.name}: ${t.rows}, ${formatBytes(t.bytes)}`).join("\n")}`,
  ].join("\n");
}
