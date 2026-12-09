import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { redactPii, RejectedError } from "./pipeline/guardrail.js";
import { askModel, type AskLlm } from "./pipeline/llm.js";
import type { Question } from "./pipeline/intake.js";
import type { LogEntry } from "./pipeline/log.js";
import { nameProject } from "./pipeline/naming.js";
import { runPipeline, type RunResult, type Step } from "./pipeline/orchestrator.js";
import { createProject, DATA_DIR, isProjectName, projectExists } from "./pipeline/storage.js";

/** One LLM or tool call, shown as activity under a reply. Full details are in the project's logs.jsonl. */
export interface Activity {
  time: string;
  agent: string;
  event: string;
  tool?: string;
  params?: Record<string, unknown>;
  model?: string;
  tokens?: number;
  durationMs?: number;
  error?: string;
}

interface UserMessage {
  id: string;
  role: "user";
  time: string;
  /** PII is redacted, as in the logs. */
  text: string;
  /** Project tagged with @. */
  project?: string;
  attachments: { name: string; size: number }[];
}

export interface AssistantMessage {
  /** Also the run id in logs.jsonl. */
  id: string;
  role: "assistant";
  time: string;
  finishedAt?: string;
  project: string;
  /** "partial" means some batches failed, so foreign keys may point to missing rows. */
  status: "running" | "needs_input" | "replied" | "done" | "partial" | "rejected" | "failed";
  step: Step;
  /** A question, an answer or an error. */
  text: string;
  /** With needs_input: questions with answers to pick from. */
  questions?: Question[];
  result?: RunResult;
  /** Mermaid code. */
  diagram?: string;
  activity: Activity[];
}

export interface Conversation {
  id: string;
  title: string;
  /** Project that messages without a tag go to. */
  project: string;
  createdAt: string;
  updatedAt: string;
  messages: (UserMessage | AssistantMessage)[];
}

export interface MessageInput {
  text: string;
  project?: string;
  attachments: { name: string; size: number; text: string }[];
}

const FILE = path.join(DATA_DIR, "conversation.json");
const conversations = new Map<string, Conversation>();

const lastReply = (c: Conversation) => c.messages.at(-1) as AssistantMessage;

if (existsSync(FILE)) {
  for (const c of JSON.parse(readFileSync(FILE, "utf8")) as Conversation[]) {
    const reply = lastReply(c);
    if (reply.status === "running") {
      Object.assign(reply, { status: "failed", text: "The server restarted during this run. Send the request again.", finishedAt: new Date().toISOString() });
    }
    conversations.set(c.id, c);
  }
}

/** Synchronous, so parallel updates cannot overwrite each other. The rename keeps the file whole if we crash. */
function save() {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(`${FILE}.tmp`, JSON.stringify([...conversations.values()], null, 2));
  renameSync(`${FILE}.tmp`, FILE);
}

export const getConversation = (id: string) => conversations.get(id);

export const listConversations = () =>
  [...conversations.values()]
    .map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, status: lastReply(c).status }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

export const isRunning = (c: Conversation) => lastReply(c).status === "running";

/** A busy project cannot start another run or be renamed. */
export const isBusy = (project: string) => [...conversations.values()].some((c) => isRunning(c) && lastReply(c).project === project);

/** Changes only the title, so the chat keeps its place in the list. PII is redacted, as in messages. */
export function renameConversation(conversation: Conversation, title: string) {
  conversation.title = redactPii(title);
  save();
}

/** Removes a chat. Its project and data stay. */
export function deleteConversation(conversation: Conversation) {
  if (isRunning(conversation)) throw new BusyError("This chat is still working. Delete it when it finishes.");
  conversations.delete(conversation.id);
  save();
}

/** Keeps links working after a project is renamed. */
export function renameInConversations(from: string, to: string) {
  for (const c of conversations.values()) {
    for (const item of [c, ...c.messages, ...c.messages.flatMap((m) => (m.role === "assistant" && m.result ? [m.result] : []))]) {
      if (item.project === from) item.project = to;
    }
  }
  save();
}

/** Adds a user message and starts the pipeline in the background. Creates the conversation when none is given. */
export async function sendMessage(input: MessageInput, existing?: Conversation, ask: AskLlm = askModel): Promise<Conversation> {
  const { attachments } = input;
  const files = attachments.map(({ name, size }) => ({ name: redactPii(name), size }));
  const text = redactPii(input.text);
  // Without a tag, follow-ups stay on the conversation's project and a new chat gets a new one.
  let project = input.project ?? existing?.project;
  // A new project is named after the request, such as "saas-dataset".
  if (!project || !(await projectExists(project))) project = await createProject(await nameProject(ask, text || files[0]?.name || ""));

  // No await from here until the run is registered, so two requests cannot both pass the check.
  if (isBusy(project) || (existing && isRunning(existing))) throw new BusyError();
  const time = new Date().toISOString();
  const conversation: Conversation = existing ?? {
    id: randomUUID(),
    title: (text || files[0].name).replace(/\s+/g, " ").slice(0, 60),
    project,
    createdAt: time,
    updatedAt: time,
    messages: [],
  };
  const reply: AssistantMessage = { id: randomUUID(), role: "assistant", time, project, status: "running", step: "guardrail", text: "", activity: [] };
  conversation.messages.push({ id: randomUUID(), role: "user", time, text, project: input.project, attachments: files }, reply);
  conversation.project = project;
  conversation.updatedAt = time;
  conversations.set(conversation.id, conversation);
  save();

  const prompt = [input.text || "Create a dataset from the attached files.", ...attachments.map((a) => `Attached file "${a.name}":\n${a.text}`)].join("\n\n");
  void run(conversation, reply, prompt, files, ask);
  return conversation;
}

export class BusyError extends Error {
  constructor(message = "This project is already generating data. Wait for it to finish.") {
    super(message);
  }
}

async function run(conversation: Conversation, reply: AssistantMessage, prompt: string, files: { name: string; size: number }[], ask: AskLlm) {
  let outcome: Partial<AssistantMessage>;
  try {
    const result = await runPipeline({ project: reply.project, prompt, files, runId: reply.id }, ask, {
      onStep: (step) => (reply.step = step),
      onLog: (entry) => {
        addActivity(reply.activity, entry);
        save();
      },
    });
    if ("questions" in result) outcome = { status: "needs_input", text: result.question, questions: result.questions };
    else if ("reply" in result) outcome = { status: "replied", text: result.reply, diagram: result.diagram };
    else outcome = { status: result.result.errors.length ? "partial" : "done", result: result.result, diagram: result.diagram };
  } catch (error) {
    if (!(error instanceof RejectedError)) console.error(`Run ${reply.id} failed`, error);
    outcome = { status: error instanceof RejectedError ? "rejected" : "failed", text: error instanceof Error ? error.message : String(error) };
  }
  Object.assign(reply, outcome, { finishedAt: new Date().toISOString() });
  conversation.updatedAt = reply.finishedAt!;
  save();
}

/** Keeps LLM and tool calls. Batches for the same columns of a file become one entry. */
function addActivity(activity: Activity[], { time, agent, event, data }: LogEntry) {
  const isLlm = event.startsWith("LLM call");
  if (!isLlm && !data.tool) return;
  const params = data.params as Record<string, unknown> | undefined;
  if (data.tool === "write_rows" && !data.error) {
    const same = activity.find((a) => a.tool === "write_rows" && !a.error && a.params!.file === params!.file && a.params!.columns === params!.columns);
    if (same) {
      same.params!.rows = Number(same.params!.rows) + Number(params!.rows);
      same.durationMs = Number(same.durationMs) + Number(data.durationMs);
      return;
    }
  }
  activity.push({
    time, agent, event,
    tool: data.tool as string | undefined,
    params: params && (data.tool === "write_rows" ? { file: params.file, rows: params.rows, columns: params.columns } : params),
    model: data.model as string | undefined,
    tokens: isLlm ? Number(data.inputTokens ?? 0) + Number(data.outputTokens ?? 0) : undefined,
    durationMs: data.durationMs as number | undefined,
    error: data.error as string | undefined,
  });
}

/** Every reply that ran the pipeline, newest first, for the jobs view. */
export function listRuns() {
  return [...conversations.values()]
    .flatMap((c) =>
      c.messages.flatMap((m) => {
        // Answers and questions created no data, so they are not jobs.
        if (m.role !== "assistant" || m.status === "replied" || m.status === "needs_input") return [];
        const writes = m.activity.filter((a) => a.tool === "write_rows");
        return [{
          id: m.id,
          conversationId: c.id,
          title: c.title,
          project: m.project,
          version: m.result?.version,
          status: m.status,
          step: m.step,
          startedAt: m.time,
          finishedAt: m.finishedAt,
          rows: m.result?.tables.reduce((n, t) => n + t.writtenRows, 0) ?? 0,
          batches: writes.length,
          failedBatches: writes.filter((a) => a.error).length,
          tokens: m.activity.reduce((n, a) => n + (a.tokens ?? 0), 0),
        }];
      }),
    )
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export interface GenerationBatch {
  file: string;
  firstRow: number;
  rows: number;
  columns: string;
  durationMs?: number;
  error?: string;
}

/** Every generator batch of a run, one per line in the project's log, which the chat activity merges. */
async function readBatches(project: string, runId: string): Promise<GenerationBatch[]> {
  const text = await readFile(path.join(DATA_DIR, project, "logs.jsonl"), "utf8").catch(() => "");
  return text
    .split("\n")
    .filter((line) => line.includes(runId) && line.includes('"write_rows"'))
    .flatMap((line) => {
      const entry = JSON.parse(line) as LogEntry;
      if (entry.runId !== runId || entry.data.tool !== "write_rows") return [];
      const p = entry.data.params as Record<string, unknown>;
      return [{ file: String(p.file), firstRow: Number(p.firstRow), rows: Number(p.rows), columns: String(p.columns), durationMs: entry.data.durationMs as number, error: entry.data.error as string | undefined }];
    })
    .sort((a, b) => a.file.localeCompare(b.file) || a.firstRow - b.firstRow || a.columns.localeCompare(b.columns, "en", { numeric: true }));
}

/** One generation run with its activity and batches, for the jobs view. */
export async function getRun(id: string) {
  for (const c of conversations.values()) {
    const index = c.messages.findIndex((m) => m.id === id && m.role === "assistant");
    if (index < 0) continue;
    const reply = c.messages[index] as AssistantMessage;
    const request = c.messages[index - 1] as UserMessage | undefined;
    const batches = isProjectName(reply.project) ? await readBatches(reply.project, reply.id) : [];
    return { ...listRuns().find((r) => r.id === id)!, request: request?.text ?? "", text: reply.text, result: reply.result, activity: reply.activity, batchList: batches };
  }
  return undefined;
}
