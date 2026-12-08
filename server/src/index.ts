import { existsSync } from "node:fs";
import express from "express";
import { Agent } from "./agent/agent.js";
import { openai_agent } from "./agent/openai.js";
import { listFiles, readCsvPage, resolveDataFile } from "./pipeline/files.js";
import { getRun, startRun } from "./pipeline/runs.js";
import { projectExists } from "./pipeline/storage.js";

const app = express();
const agent = new Agent(openai_agent);
const port = Number(process.env.PORT ?? 4000);

app.use(express.json());

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});
app.get("/api/model", async (_req, res) => {
  const result = await agent.invoke(
    "What would be a good company name for a company that makes colorful socks?",
  );
  res.json({ status: "ok", result });
});

// Start a dataset run. Pass `project` to create the next version of an existing one.
app.post("/api/runs", async (req, res) => {
  const { prompt, project } = req.body ?? {};
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 10_000) {
    res.status(400).json({ error: "prompt must be a string of 1 to 10000 characters" });
    return;
  }
  if (project !== undefined && (typeof project !== "string" || !(await projectExists(project)))) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  res.status(202).json({ runId: startRun({ prompt, project }) });
});

app.get("/api/runs/:id", (req, res) => {
  const run = getRun(req.params.id);
  if (!run) {
    res.status(404).json({ error: "run not found" });
    return;
  }
  res.json(run);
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

app.listen(port, (error) => {
  if (error) throw error;
  console.log(`Server listening on http://localhost:${port}`);
});
