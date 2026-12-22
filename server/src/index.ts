import { convertTable, FORMATS, isFormat, schemaSql, SQL_DIALECTS } from "./formats.js";
import type { Dialect } from "./etl/database.js";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import * as z from "zod";
import { askAssistant } from "./agent/agent.js";
import { redactPii } from "./pipeline/guardrail.js";
import { readLogPage } from "./pipeline/log-pages.js";
import { AttachmentError, extractFile, MAX_FILE_TEXT } from "./attachments.js";
import { sendGmailDraft } from "./agent/send-email.js";
import { BusyError, markEmailSent, deleteConversation, getConversation, isBusy, listConversations, renameConversation, renameInConversations, sendMessage, type Conversation } from "./conversations.js";
import { exportReport } from "./etl/report.js";
import { getInsights } from "./insights.js";
import { getProjectDetail, getVersion } from "./projects.js";
import { MAX_ZIP_BYTES, zipStream, type ZipEntry } from "./zip.js";
import { listFiles, readCsvPage, resolveDataFile } from "./pipeline/files.js";
import { deleteProject, isProjectName, projectDir, readSchema, projectExists, renameProject } from "./pipeline/storage.js";
import { connect } from "./etl/database.js";
import { listDatabases, readSchemaSnapshot, snapshotToSql } from "./etl/introspect.js";
import { ExportError, previewCapacity, latestVersion, getExport, renameExport, isExporting, listAllExports, listExports, removeExports, renameInExports, startExport } from "./etl/exports.js";
import { addConnection, connectionName, connectionUrl, getPublicTargets, markSource, renameConnection, removeConnection, removeTarget, renameTarget, setTarget, TargetError, urlInput } from "./etl/targets.js";
import { authorizeUrl, disconnect, finishAuthorization, IntegrationError, isIntegrationId, listIntegrations, setEnabled } from "./integrations.js";
import { findLocalProblem, getPublicSettings, isKeyRefused, listLocalModels, localServerInput, LocalServerError, saveSettings, settingsInput } from "./settings.js";

const app = express();
const port = Number(process.env.PORT ?? 4000);

app.use(express.json({ limit: "1mb" }));

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});
app.get("/api/model", async (_req, res) => {
  const result = await askAssistant(
    "What would be a good company name for a company that makes colorful socks?",
  );
  res.json({ status: "ok", result });
});

const MAX_FILES = 5;

const messageSchema = z
  .object({
    text: z.string().trim().max(20_000),
    project: z.string().optional(),
    version: z.string().regex(/^v\d+$/).optional(),
    guided: z.boolean().optional(),
    jobs: z.array(z.string().max(64)).max(3).default([]),
    attachments: z
      .array(z.object({ name: z.string().min(1).max(255), size: z.number(), text: z.string().max(MAX_FILE_TEXT) }))
      .max(MAX_FILES)
      .default([]),
  })
  .refine((m) => m.text || m.attachments.length > 0 || m.jobs.length > 0);

app.get("/api/conversations", (_req, res) => {
  res.json(listConversations());
});

app.get("/api/conversations/:id", (req, res) => {
  const conversation = getConversation(req.params.id);
  if (!conversation) {
    res.status(404).json({ error: "This chat does not exist." });
    return;
  }
  res.json(conversation);
});

const titleSchema = z.object({ title: z.string().transform((t) => t.replace(/\s+/g, " ").trim()).pipe(z.string().min(1).max(60)) });

// The Send button of a draft card: the user's click is the approval to send that draft.
app.post("/api/conversations/:id/messages/:messageId/emails/:index/send", async (req, res) => {
  const conversation = getConversation(req.params.id);
  const message = conversation?.messages.find((m) => m.id === req.params.messageId);
  const email = message?.role === "assistant" ? message.emails?.[Number(req.params.index)] : undefined;
  if (!conversation || !email) {
    res.status(404).json({ error: "This email does not exist." });
    return;
  }
  if (email.status === "sent" || !email.draftId) {
    res.status(400).json({ error: "This email was already sent." });
    return;
  }
  try {
    const { url } = await sendGmailDraft(email.draftId);
    res.json(markEmailSent(conversation, req.params.messageId, Number(req.params.index), url));
  } catch (e) {
    res.status(502).json({ error: e instanceof Error ? e.message : "Gmail could not send the email." });
  }
});

app.patch("/api/conversations/:id", (req, res) => {
  const input = titleSchema.safeParse(req.body);
  if (!input.success) {
    res.status(400).json({ error: "Use a name of 1 to 60 characters." });
    return;
  }
  const conversation = getConversation(req.params.id);
  if (!conversation) {
    res.status(404).json({ error: "This chat does not exist." });
    return;
  }
  renameConversation(conversation, input.data.title);
  res.json({ title: conversation.title });
});

app.delete("/api/conversations/:id", (req, res) => {
  const conversation = getConversation(req.params.id);
  if (!conversation) {
    res.status(404).json({ error: "This chat does not exist." });
    return;
  }
  try {
    deleteConversation(conversation);
    res.status(204).end();
  } catch (error) {
    if (!(error instanceof BusyError)) throw error;
    res.status(409).json({ error: error.message });
  }
});

// The reply is written in the background: poll the conversation until its last message is not "running".
async function handleMessage(req: Request, res: Response, existing?: Conversation) {
  const input = messageSchema.safeParse(req.body);
  if (!input.success) {
    res.status(400).json({ error: `Write a message of up to 20,000 characters, with at most ${MAX_FILES} files.` });
    return;
  }
  if (input.data.jobs.some((id) => !getExport(id))) {
    res.status(404).json({ error: "A tagged job does not exist." });
    return;
  }
  if (input.data.project !== undefined && !(await projectExists(input.data.project))) {
    res.status(404).json({ error: "The tagged project does not exist." });
    return;
  }
  try {
    res.status(202).json(await sendMessage(input.data, existing));
  } catch (error) {
    if (!(error instanceof BusyError)) throw error;
    res.status(409).json({ error: error.message });
  }
}

app.post("/api/conversations", (req, res) => handleMessage(req, res));

app.post("/api/conversations/:id/messages", async (req, res) => {
  const conversation = getConversation(req.params.id);
  if (!conversation) {
    res.status(404).json({ error: "This chat does not exist." });
    return;
  }
  await handleMessage(req, res, conversation);
});

// Body: the file itself. Returns its text, which the client sends along with the message.
app.post("/api/attachments", express.raw({ type: () => true, limit: "5mb" }), async (req, res) => {
  const name = typeof req.query.name === "string" ? req.query.name : "";
  if (!Buffer.isBuffer(req.body)) {
    res.status(400).json({ error: "The file is empty." });
    return;
  }
  try {
    res.json({ name, size: req.body.length, ...(await extractFile(name, req.body)) });
  } catch (error) {
    if (!(error instanceof AttachmentError)) throw error;
    res.status(400).json({ error: error.message });
  }
});

app.get("/api/settings", (_req, res) => {
  res.json(getPublicSettings());
});

app.put("/api/settings", async (req, res) => {
  const input = settingsInput.safeParse(req.body);
  if (!input.success) {
    const local = req.body?.provider === "local";
    res.status(400).json({ error: local ? "Enter the server address (http:// or https://) and a model name." : "This does not look like an API key." });
    return;
  }
  if (input.data.provider === "local") {
    const problem = await findLocalProblem(input.data);
    if (problem) {
      res.status(400).json({ error: problem });
      return;
    }
  } else if (input.data.apiKey && (await isKeyRefused(input.data.provider, input.data.apiKey))) {
    res.status(400).json({ error: `${input.data.provider === "openai" ? "OpenAI" : "Gemini"} refused this key.` });
    return;
  }
  saveSettings(input.data);
  res.json(getPublicSettings());
});

app.get("/api/integrations", async (_req, res) => {
  res.json(await listIntegrations());
});

app.patch("/api/integrations/:id", async (req, res) => {
  const input = z.object({ enabled: z.boolean() }).safeParse(req.body);
  if (!isIntegrationId(req.params.id) || !input.success) {
    res.status(400).json({ error: "Unknown integration." });
    return;
  }
  try {
    setEnabled(req.params.id, input.data.enabled);
  } catch (e) {
    res.status(400).json({ error: e instanceof IntegrationError ? e.message : "Could not change the integration." });
    return;
  }
  res.json(await listIntegrations());
});

app.delete("/api/integrations/:id", async (req, res) => {
  if (!isIntegrationId(req.params.id)) {
    res.status(404).json({ error: "Unknown integration." });
    return;
  }
  disconnect(req.params.id);
  res.json(await listIntegrations());
});

// Opened in a popup: sends the browser on to the provider's sign-in page.
app.get("/api/integrations/:id/auth", async (req, res) => {
  if (!isIntegrationId(req.params.id)) {
    res.status(404).send("Unknown integration.");
    return;
  }
  try {
    res.redirect(await authorizeUrl(req.params.id));
  } catch (e) {
    res.status(400).type("html").send(authDone(false, e instanceof IntegrationError ? e.message : "Sign-in failed."));
  }
});

// The provider sends the popup back here; it tells the settings page and closes.
app.get("/api/integrations/:id/callback", async (req, res) => {
  const { code, state, error } = req.query;
  if (!isIntegrationId(req.params.id) || typeof code !== "string" || typeof state !== "string") {
    res.status(400).type("html").send(authDone(false, typeof error === "string" ? `Sign-in cancelled (${error}).` : "Sign-in failed."));
    return;
  }
  try {
    await finishAuthorization(req.params.id, code, state);
    res.type("html").send(authDone(true, "Connected. You can close this window."));
  } catch (e) {
    res.status(400).type("html").send(authDone(false, e instanceof IntegrationError ? e.message : "Sign-in failed."));
  }
});

function authDone(ok: boolean, message: string) {
  const text = message.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><title>Sign-in</title><body style="font:14px system-ui;padding:32px;color:#2c333f"><p>${text}</p><script>window.opener?.postMessage({ integration: ${ok} }, location.origin);${ok ? "setTimeout(() => window.close(), 800);" : ""}</script>`;
}

// Models installed on a local server, to pick from before saving. POST, so a key stays out of the URL.
app.post("/api/settings/local-models", async (req, res) => {
  const input = localServerInput.safeParse(req.body);
  if (!input.success) {
    res.status(400).json({ error: "Enter the server address, starting with http:// or https://." });
    return;
  }
  try {
    res.json(await listLocalModels(input.data));
  } catch (error) {
    if (!(error instanceof LocalServerError)) throw error;
    res.status(400).json({ error: error.message });
  }
});

app.get("/api/projects/:name", async (req, res) => {
  if (!(await projectExists(req.params.name))) {
    res.status(404).json({ error: "This project does not exist." });
    return;
  }
  res.json(await getProjectDetail(req.params.name));
});

// All tables of a version as one zip, in CSV, TSV, JSON, JSON Lines, XML or SQL inserts (?dialect=postgres|mysql|sqlserver).
app.get("/api/projects/:name/download", async (req, res) => {
  const project = req.params.name;
  const format = req.query.format ?? "csv";
  const dialect = (req.query.dialect ?? "postgres") as Dialect;
  if (!isFormat(format) || !SQL_DIALECTS.includes(dialect)) {
    res.status(400).json({ error: `Use a format of ${FORMATS.join(", ")}, and for sql a dialect of ${SQL_DIALECTS.join(", ")}.` });
    return;
  }
  if (!(await projectExists(project))) {
    res.status(404).json({ error: "This project does not exist." });
    return;
  }
  const version = typeof req.query.version === "string" && /^v\d+$/.test(req.query.version) ? req.query.version : await latestVersion(project);
  const dataset = version ? await readSchema(project, version).catch(() => undefined) : undefined;
  if (!version || !dataset) {
    res.status(404).json({ error: "This version does not exist." });
    return;
  }
  const folder = `${project}-${version}`;
  const entries: ZipEntry[] = [];
  let bytes = 0;
  for (const table of dataset.tables) {
    const file = path.join(projectDir(project), version, `${table.name}.csv`);
    const info = await stat(file).catch(() => null);
    if (!info) continue;
    bytes += info.size;
    if (format === "csv") entries.push({ name: `${folder}/${table.name}.csv`, file });
    else entries.push({ name: `${folder}/${table.name}.${format === "sql" ? `${dialect}.sql` : format}`, stream: () => convertTable(file, dataset, table, format, dialect) });
  }
  if (format === "sql") {
    const { tables, keys } = schemaSql(dataset, dialect);
    entries.unshift({ name: `${folder}/00_create_tables.${dialect}.sql`, data: Buffer.from(tables) });
    if (keys) entries.push({ name: `${folder}/99_foreign_keys.${dialect}.sql`, data: Buffer.from(keys) });
  }
  // JSON and XML repeat column names on every row, so they grow to several times the CSV.
  if (bytes * (format === "json" || format === "jsonl" || format === "xml" ? 3 : 1) > MAX_ZIP_BYTES) {
    res.status(400).json({ error: "This version is too large for one zip. Download its tables one by one." });
    return;
  }
  entries.push({ name: `${folder}/schema.json`, data: Buffer.from(JSON.stringify(dataset, null, 2)) });
  res.set({ "content-type": "application/zip", "content-disposition": `attachment; filename="${`${folder}-${format}`.replace(/[^\w.-]+/g, "-")}.zip"` });
  // Streamed, so the size of the dataset does not matter for memory. A cancelled download is not an error.
  await pipeline(Readable.from(zipStream(entries)), res).catch((error) => {
    if (error.code !== "ERR_STREAM_PREMATURE_CLOSE") throw error;
  });
});

app.get("/api/projects/:name/versions/:version", async (req, res) => {
  const { name, version } = req.params;
  const summary = /^v\d+$/.test(version) && (await projectExists(name)) ? await getVersion(name, version) : undefined;
  if (!summary) {
    res.status(404).json({ error: "This version does not exist." });
    return;
  }
  res.json(summary);
});

// What the data is about (healthcare, finance, e-commerce, SaaS) and its key figures.
app.get("/api/projects/:name/versions/:version/insights", async (req, res) => {
  const { name, version } = req.params;
  const insights = /^v\d+$/.test(version) && (await projectExists(name)) ? await getInsights(name, version) : undefined;
  if (!insights) {
    res.status(404).json({ error: "This version does not exist." });
    return;
  }
  res.json(insights);
});

app.patch("/api/projects/:name", async (req, res) => {
  const from = req.params.name;
  const to = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (!isProjectName(to)) {
    res.status(400).json({ error: "Use 1 to 64 letters, numbers, spaces, hyphens or underscores, starting with a letter or number." });
    return;
  }
  if (!(await projectExists(from))) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  if (isBusy(from) || isExporting(from)) {
    res.status(409).json({ error: "This project is generating or exporting data. Rename it when that finishes." });
    return;
  }
  if (!(await renameProject(from, to))) {
    res.status(409).json({ error: "A project with this name already exists." });
    return;
  }
  renameInConversations(from, to);
  renameTarget(from, to);
  renameInExports(from, to);
  res.json({ name: to });
});

// Chats that used the project stay; their next message starts a new project.
app.delete("/api/projects/:name", async (req, res) => {
  const project = req.params.name;
  if (!(await projectExists(project))) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  if (isBusy(project) || isExporting(project)) {
    res.status(409).json({ error: "This project is generating or exporting data. Delete it when that finishes." });
    return;
  }
  await deleteProject(project);
  removeTarget(project);
  removeExports(project);
  res.status(204).end();
});

// Target databases. Connection strings are stored on the server and never sent back with a password.
app.get("/api/targets", (_req, res) => {
  res.json(getPublicTargets());
});

const targetSchema = z.union([
  z.object({ name: connectionName, url: urlInput, createDatabase: z.boolean().default(false) }),
  z.object({ connectionId: z.string().min(1) }),
]);

app.put("/api/projects/:name/target", async (req, res) => {
  const project = req.params.name;
  const input = targetSchema.safeParse(req.body);
  if (!input.success) {
    res.status(400).json({ error: "Give the connection a name of up to 40 characters, and use a sqlserver://, postgresql:// or mysql:// connection string with a host. SQL Server also takes Server=...;Database=...;User Id=...;Password=..." });
    return;
  }
  if (!(await projectExists(project))) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  if (isExporting(project)) {
    res.status(409).json({ error: "This project is exporting. Change the target when that finishes." });
    return;
  }
  try {
    const { label, database, dialect } = await setTarget(project, input.data);
    res.json({ label, database, dialect });
  } catch (error) {
    // Connection problems are the user's to fix, so show them.
    res.status(400).json({ error: error instanceof TargetError || error instanceof Error ? error.message : "Could not connect." });
  }
});

app.delete("/api/projects/:name/target", (req, res) => {
  removeTarget(req.params.name);
  res.status(204).end();
});

const connectionSchema = z.object({ name: connectionName, dialect: z.enum(["postgres", "mysql", "sqlserver", "oracle"]), url: urlInput });

app.post("/api/connections", async (req, res) => {
  const input = connectionSchema.safeParse(req.body);
  if (!input.success) {
    res.status(400).json({ error: "Give the connection a name of up to 40 characters, and use a postgresql://, mysql://, sqlserver:// or oracle:// connection string with a host." });
    return;
  }
  try {
    res.status(201).json(await addConnection(input.data.name, input.data.dialect, input.data.url));
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Could not connect." });
  }
});

app.patch("/api/connections/:id", (req, res) => {
  const name = connectionName.safeParse(req.body?.name);
  if (!name.success) {
    res.status(400).json({ error: "Use a name of 1 to 40 characters." });
    return;
  }
  try {
    if (!renameConnection(req.params.id, name.data)) {
      res.status(404).json({ error: "This connection does not exist." });
      return;
    }
    res.json({ name: name.data });
  } catch (error) {
    if (!(error instanceof TargetError)) throw error;
    res.status(409).json({ error: error.message });
  }
});

app.delete("/api/connections/:id", (req, res) => {
  if (!removeConnection(req.params.id)) {
    res.status(409).json({ error: "A project still uses this connection." });
    return;
  }
  res.status(204).end();
});

// Databases on a saved server, to pick one whose schema to replicate.
app.get("/api/connections/:id/databases", async (req, res) => {
  const url = connectionUrl(req.params.id);
  if (!url) {
    res.status(404).json({ error: "This connection does not exist." });
    return;
  }
  try {
    const db = await connect(url);
    try {
      res.json(await listDatabases(db));
    } finally {
      await db.close().catch(() => {});
    }
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Could not connect." });
  }
});

// The design of a database (no rows) as a .sql attachment for the chat. The database is remembered as a
// schema source, so exports never write test data into it.
app.get("/api/connections/:id/schema", async (req, res) => {
  const database = typeof req.query.database === "string" ? req.query.database.trim() : "";
  const url = database ? connectionUrl(req.params.id, database) : undefined;
  const name = getPublicTargets().connections.find((c) => c.id === req.params.id)?.name;
  if (!url || !name) {
    res.status(url ? 404 : 400).json({ error: url ? "This connection does not exist." : "Pick a database." });
    return;
  }
  try {
    const db = await connect(url);
    try {
      const snapshot = await readSchemaSnapshot(db, database);
      if (!snapshot.tables.length) {
        res.status(400).json({ error: `${database} has no tables to replicate.` });
        return;
      }
      markSource(req.params.id, database);
      const text = snapshotToSql(snapshot, name);
      res.json({ name: `${database}-schema.sql`, size: Buffer.byteLength(text), text: text.slice(0, MAX_FILE_TEXT), truncated: text.length > MAX_FILE_TEXT, tables: snapshot.tables.length });
    } finally {
      await db.close().catch(() => {});
    }
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Could not read the schema." });
  }
});

// The SQL agent's capacity check without loading: expected storage vs what the target has left.
app.get("/api/projects/:name/capacity", async (req, res) => {
  const version = typeof req.query.version === "string" && /^v\d+$/.test(req.query.version) ? req.query.version : undefined;
  if (!(await projectExists(req.params.name))) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  try {
    res.json(await previewCapacity(req.params.name, version));
  } catch (error) {
    if (!(error instanceof ExportError)) throw error;
    res.status(error.status).json({ error: error.message });
  }
});

const exportSchema = z.object({ version: z.string().regex(/^v\d+$/).optional() });

app.post("/api/projects/:name/exports", async (req, res) => {
  const project = req.params.name;
  const input = exportSchema.safeParse(req.body ?? {});
  if (!input.success) {
    res.status(400).json({ error: "Invalid version." });
    return;
  }
  if (!(await projectExists(project))) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  if (isBusy(project)) {
    res.status(409).json({ error: "This project is generating data. Export it when that finishes." });
    return;
  }
  try {
    res.status(202).json(await startExport(project, input.data.version));
  } catch (error) {
    if (!(error instanceof ExportError)) throw error;
    res.status(error.status).json({ error: error.message });
  }
});

app.get("/api/projects/:name/exports", (req, res) => {
  res.json(listExports(req.params.name));
});

// Every ETL export, newest first, for the jobs view.
app.get("/api/jobs", (_req, res) => {
  res.json(listAllExports());
});

app.patch("/api/exports/:id", (req, res) => {
  const name = titleSchema.safeParse({ title: req.body?.name });
  if (!name.success) {
    res.status(400).json({ error: "Use a name of 1 to 60 characters." });
    return;
  }
  if (!renameExport(req.params.id, redactPii(name.data.title))) {
    res.status(404).json({ error: "This export does not exist." });
    return;
  }
  res.json({ name: getExport(req.params.id)!.name });
});

// A PDF report of one export: summary, timeline, tables, every batch, quality checks, issues.
app.get("/api/exports/:id/report", async (req, res) => {
  const job = getExport(req.params.id);
  if (!job) {
    res.status(404).json({ error: "This export does not exist." });
    return;
  }
  const pdf = await exportReport(job);
  const file = `${job.name.replace(/[^\w.-]+/g, "-")}-report.pdf`;
  res.set({ "content-type": "application/pdf", "content-disposition": `attachment; filename="${file}"` }).send(pdf);
});

app.get("/api/exports/:id", (req, res) => {
  const job = getExport(req.params.id);
  if (!job) {
    res.status(404).json({ error: "This export does not exist." });
    return;
  }
  res.json(job);
});

const PAGE_SIZE = 50;

app.get("/api/files", async (_req, res) => {
  res.json(await listFiles());
});

// One page of a CSV as JSON: ?path=project-x/v1/user.csv&page=1&search=text
app.get("/api/files/table", async (req, res) => {
  const file = resolveDataFile(req.query.path);
  if (!file?.endsWith(".csv") || !existsSync(file)) {
    res.status(404).json({ error: "file not found" });
    return;
  }
  const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
  const search = typeof req.query.search === "string" ? req.query.search : "";
  // Typing in the search box cancels the previous request; stop reading the file then.
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  try {
    res.json({ ...(await readCsvPage(file, page, PAGE_SIZE, search, abort.signal)), page, pageSize: PAGE_SIZE });
  } catch (error) {
    if (!abort.signal.aborted) throw error;
  }
});

// One page of a log as JSON, newest entries first: ?path=project-x/logs.jsonl&page=1
app.get("/api/files/logs", async (req, res) => {
  const file = resolveDataFile(req.query.path);
  if (!file?.endsWith(".jsonl") || !existsSync(file)) {
    res.status(404).json({ error: "file not found" });
    return;
  }
  const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
  res.json(await readLogPage(file, page, PAGE_SIZE));
});

// The file itself, for schema.json and downloads.
app.get("/api/files/raw", (req, res) => {
  const file = resolveDataFile(req.query.path);
  if (!file || !existsSync(file)) {
    res.status(404).json({ error: "file not found" });
    return;
  }
  // ?download=1 saves the file instead of showing it.
  if (req.query.download) res.attachment(path.basename(file));
  res.sendFile(file, { dotfiles: "allow" });
});

// Express shows errors as HTML by default; the dashboard needs JSON.
app.use((error: any, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(error);
  const status = error.status ?? 500;
  if (status >= 500) console.error(error);
  res.status(status).json({ error: status === 413 ? "The file is too large. The limit is 5 MB." : status < 500 ? "Invalid request." : "Something went wrong on the server." });
});

app.listen(port, (error) => {
  if (error) throw error;
  console.log(`Server listening on http://localhost:${port}`);
});
