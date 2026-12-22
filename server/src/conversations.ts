import { randomUUID } from "node:crypto";
import type { Records } from "./pipeline/records.js";
import type { Email } from "./agent/app-files.js";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { redactPii, RejectedError } from "./pipeline/guardrail.js";
import { askModel, type AskLlm } from "./pipeline/llm.js";
import { questionText, type Question } from "./pipeline/intake.js";
import { detectLanguage, normalizeArabic, pickedInEnglish, translateToArabic, translateToEnglish, type Language } from "./pipeline/language.js";
import { nameProject } from "./pipeline/naming.js";
import { runPipeline, type GenerationJob, type RunResult, type Step } from "./pipeline/orchestrator.js";
import { answerCapacity, asksCapacity } from "./capacity/agent.js";
import { describeExport, getExport } from "./etl/exports.js";
import type { GuideStage } from "./pipeline/guide.js";
import { keepSchemaOnly, readSqlTables } from "./pipeline/sql-tables.js";
import { createLog, withLog, type Log, type LogEntry } from "./pipeline/log.js";
import { createProject, DATA_DIR, projectExists, readLatestSchema } from "./pipeline/storage.js";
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
  /** As typed. PII is redacted, as in the logs. */
  text: string;
  /** Missing in chats from before Arabic support, which are English. */
  language?: Language;
  /** Arabic messages only: one spelling, plain digits and punctuation. */
  normalizedText?: string;
  /** Arabic messages only: what the pipeline works with. */
  englishText?: string;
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
  /** A question, an answer or an error, in the language of the message it answers. */
  text: string;
  language?: Language;
  /** Arabic replies only: the text before translation. */
  englishText?: string;
  /** With needs_input: questions with answers to pick from. */
  questions?: Question[];
  /** Arabic replies only: a picked answer is sent to the pipeline as its English original. */
  englishQuestions?: Question[];
  /** With needs_input in a guided chat: what the user is asked to confirm. */
  guide?: GuideStage;
  result?: RunResult;
  /** Runs larger than one job: each job's rows and status. */
  jobs?: GenerationJob[];
  /** Mermaid code. */
  diagram?: string;
  /** With a query: rows read from the generated files, shown as tables. */
  records?: Records[];
  /** A SQL query the user asked for. Written for them, never run. */
  sql?: string;
  /** Emails an integration wrote (drafts or sent), shown as cards. */
  emails?: Email[];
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
  /** Starts a guided chat: the user confirms the schema, sample rows and row count in turn. New chats only. */
  guided?: boolean;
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
/** A draft card was sent: it now shows as sent. */
export function markEmailSent(conversation: Conversation, messageId: string, index: number, url?: string) {
  const message = conversation.messages.find((m) => m.id === messageId);
  const email = message?.role === "assistant" ? message.emails?.[index] : undefined;
  if (!email) return undefined;
  Object.assign(email, { status: "sent", draftId: undefined, ...(url && { url }) });
  save();
  return email;
}

export function renameConversation(conversation: Conversation, title: string) {
  conversation.title = redactPii(title);
  save();
}

const MAX_OTHER_REQUESTS = 10;
/** Names given to the translator to leave in English. */
const MAX_NAMES = 300;

/** What this chat did in other projects, oldest first. Each project has its own memory, which knows nothing of the others. */
function describeOtherProjects(conversation: Conversation, project: string): string {
  const lines = conversation.messages.flatMap((m, i) => {
    const answer = conversation.messages[i + 1];
    if (m.role !== "user" || answer?.role !== "assistant" || answer.project === project) return [];
    const outcome = answer.result ? `created ${answer.result.version} with ${answer.result.tables.map((t) => `${t.name} (${t.writtenRows} rows)`).join(", ")}` : shortText(answer.englishText ?? answer.text ?? "");
    const tags = [m.jobs?.length && `export jobs: ${m.jobs.map((j) => j.name).join(", ")}`, m.attachments?.length && `files: ${m.attachments.map((f) => f.name).join(", ")}`].filter(Boolean).join("; ");
    return [`project ${answer.project}${m.version ? ` ${m.version}` : ""}: "${shortText(m.englishText ?? m.text)}" -> ${outcome}${tags && ` [${tags}]`}`];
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

interface ReadMessage {
  language: Language;
  normalizedText?: string;
  /** Null when an Arabic message could not be translated. */
  englishText: string | null;
}

/** Finds the language of a message and, for Arabic, its normalized and English versions. `text` is already redacted. */
async function readMessage(ask: AskLlm, log: Log, text: string, existing?: Conversation): Promise<ReadMessage> {
  const previous = existing && lastReply(existing);
  const picked = previous?.language === "ar" ? pickedInEnglish(text, previous.questions, previous.englishQuestions) : null;
  // "500", or one English word such as a table name, answers in the language of the question.
  const detected = detectLanguage(text);
  const inherits = detected === null || (detected === "en" && previous?.status === "needs_input" && !/\s/.test(text.trim()));
  const language = picked !== null ? "ar" : (inherits && previous?.language) || detected || "en";
  if (language === "en") return { language, englishText: text };

  // Again redacted: invisible characters may have hidden personal data.
  const normalizedText = redactPii(normalizeArabic(text));
  log("translator", "Arabic normalized", { tool: "normalize_arabic", params: { characters: text.length }, normalizedText });
  if (picked !== null) return { language, normalizedText, englishText: picked };
  if (!/\p{Script=Arabic}/u.test(normalizedText)) return { language, normalizedText, englishText: normalizedText };
  return { language, normalizedText, englishText: await translateToEnglish(withLog(ask, log, "translator"), log, normalizedText, previous?.englishText ?? previous?.text) };
}

/** Adds a user message and starts the pipeline in the background. Creates the conversation when none is given. */
export async function sendMessage(input: MessageInput, existing?: Conversation, ask: AskLlm = askModel): Promise<Conversation> {
  const { attachments } = input;
  const files = attachments.map(({ name, size }) => ({ name: redactPii(name), size }));
  const text = redactPii(input.text);
  if (existing && isRunning(existing)) throw new BusyError(); // before paying for a translation
  const replyId = randomUUID();
  // The project, and so its log, may not exist yet: it is named after the English text.
  const waiting: Parameters<Log>[] = [];
  const { language, normalizedText, englishText } = await readMessage(ask, (...entry) => waiting.push(entry), text, existing);
  // What the pipeline works with. Most models also understand untranslated Arabic.
  const english = englishText ?? normalizedText ?? text;
  // Without a tag, follow-ups stay on the conversation's project and a new chat gets a new one.
  const jobs = (input.jobs ?? []).flatMap((id) => {
    const job = getExport(id);
    return job ? [job] : [];
  });
  // A new chat about a job stays on the job's project instead of creating an empty one.
  let project = input.project ?? existing?.project ?? jobs[0]?.project;
  // A new project is named after the request, such as "saas-dataset".
  if (!project || !(await projectExists(project))) project = await createProject(await nameProject(ask, english || files[0]?.name || ""));
  const earlyLog: LogEntry[] = [];
  const log = createLog(project, replyId, (e) => earlyLog.push(e));
  for (const entry of waiting) log(...entry);
  // Space questions go to the capacity agent first; its measured facts become context for the reply.
  const capacity = asksCapacity(readSqlTables(keepSchemaOnly(english)).rest) // a pasted schema may have a "size" column
    ? await answerCapacity(ask, log, english, project).then(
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
  const reply: AssistantMessage = { id: replyId, role: "assistant", time, project, status: "running", step: "guardrail", text: "", language, activity: [] };
  for (const entry of earlyLog) addActivity(reply.activity, entry);
  conversation.messages.push({ id: randomUUID(), role: "user", time, text, language, ...(language === "ar" && { normalizedText, ...(englishText !== null && { englishText }) }), project: input.project, ...(input.project && input.version && { version: input.version }), ...(jobs.length && { jobs: jobs.map((j) => ({ id: j.id, name: redactPii(j.name) })) }), attachments: files }, reply);
  conversation.project = project;
  conversation.updatedAt = time;
  conversations.set(conversation.id, conversation);
  save();

  const prompt = [
    (language === "ar" ? english : input.text) || (jobs.length ? "Explain how this export went." : "Create a dataset from the attached files."),
    ...jobs.map((j) => `Tagged ${describeExport(j.id)}`),
    ...(capacity ? [capacity] : []),
    ...(input.project && input.version ? [`Tagged version ${input.version} of project ${input.project}: questions and records refer to this version.`] : []),
    ...attachments.map((a) => `Attached file "${a.name}":\n${a.text}`),
  ].join("\n\n");
  void run(conversation, reply, prompt, files, ask, input.project ? input.version : undefined, describeOtherProjects(conversation, project), !existing && input.guided);
  return conversation;
}

export class BusyError extends Error {
  constructor(message = "This project is already generating data. Wait for it to finish.") {
    super(message);
  }
}

async function run(conversation: Conversation, reply: AssistantMessage, prompt: string, files: { name: string; size: number }[], ask: AskLlm, version?: string, otherProjects?: string, guided?: boolean) {
  let outcome: Partial<AssistantMessage>;
  try {
    const result = await runPipeline({ project: reply.project, prompt, files, runId: reply.id, version, otherProjects, guided }, ask, {
      onStep: (step) => (reply.step = step),
      onJobs: (jobs) => {
        reply.jobs = jobs;
        save();
      },
      onLog: (entry) => {
        addActivity(reply.activity, entry);
        save();
      },
    });
    if ("guide" in result) {
      const { question, questions, intro, guide, diagram, records, sql } = result;
      outcome = { status: "needs_input", text: [intro, question].filter(Boolean).join("\n"), questions, guide, diagram, ...(records?.length && { records }), ...(sql && { sql }) };
    } else if ("questions" in result) outcome = { status: "needs_input", text: result.question, questions: result.questions };
    else if ("reply" in result) outcome = { status: "replied", text: result.reply, diagram: result.diagram, ...(result.records?.length && { records: result.records }), ...(result.sql && { sql: result.sql }), ...(result.emails?.length && { emails: result.emails }) };
    else outcome = { status: result.result.errors.length ? "partial" : "done", result: result.result, diagram: result.diagram };
  } catch (error) {
    if (!(error instanceof RejectedError)) console.error(`Run ${reply.id} failed`, error);
    outcome = { status: error instanceof RejectedError ? "rejected" : "failed", text: error instanceof Error ? error.message : String(error) };
  }
  if (reply.language === "ar") outcome = { ...outcome, ...(await inArabic(reply, outcome, ask)) };
  Object.assign(reply, outcome, { finishedAt: new Date().toISOString() });
  conversation.updatedAt = reply.finishedAt!;
  save();
}

/** The texts of a reply in Arabic, next to their English originals. Data, names and diagrams stay as they are. */
async function inArabic(reply: AssistantMessage, { text = "", questions = [] }: Partial<AssistantMessage>, ask: AskLlm): Promise<Partial<AssistantMessage>> {
  if (!text) return {};
  const log = createLog(reply.project, reply.id, (entry) => {
    addActivity(reply.activity, entry);
    save();
  });
  const schema = await readLatestSchema(reply.project).catch(() => undefined);
  const names = [...new Set([reply.project, ...(schema?.tables ?? []).flatMap((t) => [t.name, ...t.columns.map((c) => c.name)])])].slice(0, MAX_NAMES);
  // With questions, the text is the questions joined, after an introduction in a guided chat.
  const intro = questions.length && text.endsWith(questionText(questions)) ? text.slice(0, -questionText(questions).length).trim() : "";
  const texts = questions.length ? [...(intro && [intro]), ...questions.flatMap((q) => [q.question, ...q.options])] : [text];
  const arabic = await translateToArabic(withLog(ask, log, "translator"), log, texts, names);
  if (!questions.length) return { text: arabic[0], englishText: text };
  const arabicIntro = intro && arabic.shift()!;
  const translated = questions.map((q) => {
    const [question, ...options] = arabic.splice(0, q.options.length + 1).map((t) => t.replace(/\s+/g, " "));
    // Two options with the same Arabic text could not be told apart.
    return new Set(options).size === options.length ? { question, options } : { question, options: q.options };
  });
  return { text: [arabicIntro, questionText(translated)].filter(Boolean).join("\n"), englishText: text, questions: translated, englishQuestions: questions };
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

