import { randomUUID } from "node:crypto";
import type { Records } from "./pipeline/records.js";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { redactPii, RejectedError } from "./pipeline/guardrail.js";
import { askModel, type AskLlm } from "./pipeline/llm.js";
import type { Question } from "./pipeline/intake.js";
import { nameProject } from "./pipeline/naming.js";
import { runPipeline, type RunResult, type Step } from "./pipeline/orchestrator.js";
import { answerCapacity, asksCapacity } from "./capacity/agent.js";
import { describeExport, getExport } from "./etl/exports.js";
import { createLog, type LogEntry } from "./pipeline/log.js";
import { createProject, DATA_DIR, projectExists } from "./pipeline/storage.js";
import { shortText } from "./pipeline/timeline.js";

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
  /** Version tagged with it, as in @project-v2. */
  version?: string;
  /** Export jobs tagged with @, as context. */
  jobs?: { id: string; name: string }[];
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
  /** With a query: rows read from the generated files, shown as tables. */
  records?: Records[];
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
  /** A version of the tagged project (@project-v2). */
  version?: string;
  /** Export job ids tagged with @. */
  jobs?: string[];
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

const MAX_OTHER_REQUESTS = 10;

/** What this chat did in other projects, oldest first. Each project has its own memory, which knows nothing of the others. */
function describeOtherProjects(conversation: Conversation, project: string): string {
  const lines = conversation.messages.flatMap((m, i) => {
    const answer = conversation.messages[i + 1];
    if (m.role !== "user" || answer?.role !== "assistant" || answer.project === project) return [];
    const outcome = answer.result ? `created ${answer.result.version} with ${answer.result.tables.map((t) => `${t.name} (${t.writtenRows} rows)`).join(", ")}` : shortText(answer.text ?? "");
    const tags = [m.jobs?.length && `export jobs: ${m.jobs.map((j) => j.name).join(", ")}`, m.attachments?.length && `files: ${m.attachments.map((f) => f.name).join(", ")}`].filter(Boolean).join("; ");
    return [`project ${answer.project}${m.version ? ` ${m.version}` : ""}: "${shortText(m.text)}" -> ${outcome}${tags && ` [${tags}]`}`];
  });
  return lines.slice(-MAX_OTHER_REQUESTS).map((line, i) => `${i + 1}. ${line}`).join("\n");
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
  const jobs = (input.jobs ?? []).flatMap((id) => {
    const job = getExport(id);
    return job ? [job] : [];
  });
  // A new chat about a job stays on the job's project instead of creating an empty one.
  let project = input.project ?? existing?.project ?? jobs[0]?.project;
  // A new project is named after the request, such as "saas-dataset".
  if (!project || !(await projectExists(project))) project = await createProject(await nameProject(ask, text || files[0]?.name || ""));
  // Space questions go to the capacity agent first; its measured facts become context for the reply.
  const replyId = randomUUID();
  const capacityLog: LogEntry[] = [];
  const capacity = asksCapacity(text)
    ? await answerCapacity(ask, createLog(project, replyId, (e) => capacityLog.push(e)), text, project).then(
        (a) => a.context,
        (error) => `Capacity check could not run: ${error instanceof Error ? error.message : String(error)}`,
      )
    : undefined;

  // No await from here until the run is registered, so two requests cannot both pass the check.
  if (isBusy(project) || (existing && isRunning(existing))) throw new BusyError();
  const time = new Date().toISOString();
  const conversation: Conversation = existing ?? {
    id: randomUUID(),
    title: (text || files[0]?.name || jobs[0].name).replace(/\s+/g, " ").slice(0, 60),
    project,
    createdAt: time,
    updatedAt: time,
    messages: [],
  };
  const reply: AssistantMessage = { id: replyId, role: "assistant", time, project, status: "running", step: "guardrail", text: "", activity: [] };
  for (const entry of capacityLog) addActivity(reply.activity, entry);
  conversation.messages.push({ id: randomUUID(), role: "user", time, text, project: input.project, ...(input.project && input.version && { version: input.version }), ...(jobs.length && { jobs: jobs.map((j) => ({ id: j.id, name: redactPii(j.name) })) }), attachments: files }, reply);
  conversation.project = project;
  conversation.updatedAt = time;
  conversations.set(conversation.id, conversation);
  save();

  const prompt = [
    input.text || (jobs.length ? "Explain how this export went." : "Create a dataset from the attached files."),
    ...jobs.map((j) => `Tagged ${describeExport(j.id)}`),
    ...(capacity ? [capacity] : []),
    ...(input.project && input.version ? [`Tagged version ${input.version} of project ${input.project}: questions and records refer to this version.`] : []),
    ...attachments.map((a) => `Attached file "${a.name}":\n${a.text}`),
  ].join("\n\n");
  void run(conversation, reply, prompt, files, ask, input.project ? input.version : undefined, describeOtherProjects(conversation, project));
  return conversation;
}

export class BusyError extends Error {
  constructor(message = "This project is already generating data. Wait for it to finish.") {
    super(message);
  }
}

async function run(conversation: Conversation, reply: AssistantMessage, prompt: string, files: { name: string; size: number }[], ask: AskLlm, version?: string, otherProjects?: string) {
  let outcome: Partial<AssistantMessage>;
  try {
    const result = await runPipeline({ project: reply.project, prompt, files, runId: reply.id, version, otherProjects }, ask, {
      onStep: (step) => (reply.step = step),
      onLog: (entry) => {
        addActivity(reply.activity, entry);
        save();
      },
    });
    if ("questions" in result) outcome = { status: "needs_input", text: result.question, questions: result.questions };
    else if ("reply" in result) outcome = { status: "replied", text: result.reply, diagram: result.diagram, ...(result.records?.length && { records: result.records }) };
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

