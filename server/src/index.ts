import { existsSync } from "node:fs";
import express, { type NextFunction, type Request, type Response } from "express";
import * as z from "zod";
import { askAssistant } from "./agent/agent.js";
import { AttachmentError, extractFile, MAX_FILE_TEXT } from "./attachments.js";
import { BusyError, deleteConversation, getConversation, isBusy, listConversations, renameConversation, renameInConversations, sendMessage, type Conversation } from "./conversations.js";
import { listFiles, readCsvPage, resolveDataFile } from "./pipeline/files.js";
import { deleteProject, isProjectName, projectExists, renameProject } from "./pipeline/storage.js";
import { getPublicSettings, isKeyRefused, saveSettings, settingsInput } from "./settings.js";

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
    text: z.string().trim().max(10_000),
    project: z.string().optional(),
    attachments: z
      .array(z.object({ name: z.string().min(1).max(255), size: z.number(), text: z.string().max(MAX_FILE_TEXT) }))
      .max(MAX_FILES)
      .default([]),
  })
  .refine((m) => m.text || m.attachments.length > 0);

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
    res.status(400).json({ error: `Write a message of up to 10,000 characters, with at most ${MAX_FILES} files.` });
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
    res.status(400).json({ error: "This does not look like an API key." });
    return;
  }
  const { provider, apiKey } = input.data;
  if (apiKey && (await isKeyRefused(provider, apiKey))) {
    res.status(400).json({ error: `${provider === "openai" ? "OpenAI" : "Gemini"} refused this key.` });
    return;
  }
  saveSettings(input.data);
  res.json(getPublicSettings());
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
  if (isBusy(from)) {
    res.status(409).json({ error: "This project is generating data. Rename it when that finishes." });
    return;
  }
  if (!(await renameProject(from, to))) {
    res.status(409).json({ error: "A project with this name already exists." });
    return;
  }
  renameInConversations(from, to);
  res.json({ name: to });
});

// Chats that used the project stay; their next message starts a new project.
app.delete("/api/projects/:name", async (req, res) => {
  const project = req.params.name;
  if (!(await projectExists(project))) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  if (isBusy(project)) {
    res.status(409).json({ error: "This project is generating data. Delete it when that finishes." });
    return;
  }
  await deleteProject(project);
  res.status(204).end();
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
  res.json({ ...(await readCsvPage(file, page, PAGE_SIZE, search)), page, pageSize: PAGE_SIZE });
});

// The file itself, for schema.json and downloads.
app.get("/api/files/raw", (req, res) => {
  const file = resolveDataFile(req.query.path);
  if (!file || !existsSync(file)) {
    res.status(404).json({ error: "file not found" });
    return;
  }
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
