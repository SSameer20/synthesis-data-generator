import type { Email } from "../agent/app-files.js";
import { runIntegrationAgent } from "../agent/integration-agent.js";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseCsv } from "./csv.js";
import { describeRecords, readRecords, type Records } from "./records.js";
import { compactionDone, compactLater, readConversation, saveConversation, type Conversation } from "./conversation.js";
import { PRODUCTS } from "../etl/database.js";
import { getTarget } from "../etl/targets.js";
import { cleanMermaid, drawWithModel, readErTables, schemaDiagram, tableBlocks } from "./diagram.js";
import { BATCH_COLUMNS, generateBatch, type Batch, type RunCache } from "./generator.js";
import { guardrail, isPlainSchemaRequest, needsGuardrail, redactPii, RejectedError, restoreEmails } from "./guardrail.js";
import { CHANGE_QUESTION, isSameDesign, readAnswer, readRowCount, SAMPLE_ROWS, sampleOf, scaleRows, stageQuestion, totalRows, withRowsOf, type Guide, type GuideStage } from "./guide.js";
import { asksForNewSchema, intake, isPlainDiagramRequest, isPlainEdit, plainIntake, questionText, type Intake, type Question } from "./intake.js";
import { askModel, type AskLlm } from "./llm.js";
import { createLog, withLog, type Log, type LogEntry } from "./log.js";
import { mergeTable, partName, removeParts } from "./merger.js";
import { research } from "./research.js";
import type { Dataset } from "./schema.js";
import { keepSchemaOnly, readSqlTables, type DrawnTable } from "./sql-tables.js";
import { createEntry } from "./timeline.js";
import { databaseFor, writeSql } from "./sql-query.js";
import { createSample, createVersion, readLatestSchema, readSchema, removeSample, versionDir } from "./storage.js";

const BATCH_ROWS = 1000;
/** Large tables use larger batches: a part per 1000 rows would mean thousands of graph steps, files and log lines. */
const MAX_BATCH_ROWS = 20_000;
const BATCHES_PER_TABLE = 50;
/** A safety ceiling, not a working limit: larger runs are split into jobs below. */
const MAX_TOTAL_ROWS = Number(process.env.MAX_ROWS) || 100_000_000;
/** Rows per generation job. Jobs run one after another with a short pause, so a 10 million row run is 5 jobs. */
const JOB_ROWS = Number(process.env.JOB_ROWS) || 2_000_000;
const JOB_PAUSE_MS = Number(process.env.JOB_PAUSE_MS ?? 2000);
const PARALLEL_GENERATORS = 10;
/** Characters kept of a finished request. Attached files are long, and their columns are in schema.json by then. */
const MAX_REMEMBERED = 3000;

export type Step = "guardrail" | "intake" | "research" | "generate";

interface BatchResult {
  batch: Batch;
  error?: string;
}

interface MergeResult {
  table: string;
  written: number;
  errors: string[];
}

export interface RunInput {
  project: string;
  /** The user's message, followed by the text of any attached files. */
  prompt: string;
  /** Attached files, for the log. */
  files?: { name: string; size: number }[];
  runId?: string;
  /** A version the user tagged (@project-v2): records are read from it unless the message names another. */
  version?: string;
  /** What the same chat did in other projects, whose memory is kept apart. Redacted. */
  otherProjects?: string;
  /** The first message of a chat started from a domain card: schema, sample and row count are confirmed one by one. A message that asks for a new schema starts the same. */
  guided?: boolean;
}

/** One part of a large run. Shown in the chat while the run works. */
export interface GenerationJob {
  /** 1-based position. */
  index: number;
  rows: number;
  status: "queued" | "generating" | "generated" | "failed";
  /** Batches of the job that failed. */
  failed?: number;
}

interface RunEvents {
  onStep?: (step: Step) => void;
  onLog?: (entry: LogEntry) => void;
  /** Called whenever a job changes status. Only for runs of more than one job. */
  onJobs?: (jobs: GenerationJob[]) => void;
}

const State = Annotation.Root({
  /** The user's message; PII is removed by the guardrail. */
  prompt: Annotation<string>,
  intake: Annotation<Intake>,
  version: Annotation<string>,
  dataset: Annotation<Dataset>,
  batches: Annotation<Batch[]>,
  results: Annotation<BatchResult[]>({ reducer: (a, b) => a.concat(b), default: () => [] }),
  merged: Annotation<MergeResult[]>,
});

/** Tables as text for the SQL writer. */
const describeTables = (tables: { name: string; columns: (DrawnTable["columns"][number] & { allowedValues?: string[] | null })[] }[]) =>
  tables
    .map((t) => `${t.name}(\n${t.columns.map((c) => `  ${c.name} ${c.type}${c.primaryKey ? " primary key" : ""}${c.references ? ` references ${c.references}` : ""}${c.allowedValues?.length ? ` one of: ${c.allowedValues.slice(0, 20).join(", ")}` : ""}`).join("\n")}\n)`)
    .join("\n");

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Groups batches into jobs of about JOB_ROWS rows. Batches of the same rows (column splits) stay together. */
export function planJobs(batches: Batch[], jobRows = JOB_ROWS): Batch[][] {
  const jobs: Batch[][] = [];
  let current: Batch[] = [];
  let rows = 0;
  let lastKey = "";
  for (const batch of batches) {
    const key = `${batch.table}/${batch.start}`;
    if (key !== lastKey && rows >= jobRows) {
      jobs.push(current);
      current = [];
      rows = 0;
    }
    if (key !== lastKey) rows += batch.count;
    lastKey = key;
    current.push(batch);
  }
  if (current.length) jobs.push(current);
  return jobs;
}

/** Runs `each` on every item, at most `limit` at a time. */
async function inParallel<T>(items: T[], limit: number, each: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await each(items[next++]);
  }));
}

/** Splits each table by rows and, when wide, by columns. Ranges never overlap. */
export function planBatches(dataset: Dataset, project: string, version: string): Batch[] {
  const batches: Batch[] = [];
  for (const table of dataset.tables) {
    const size = Math.min(MAX_BATCH_ROWS, Math.max(BATCH_ROWS, Math.ceil(table.rows / BATCHES_PER_TABLE / BATCH_ROWS) * BATCH_ROWS));
    for (let start = 0; start < table.rows; start += size) {
      for (let columnStart = 0; columnStart < table.columns.length; columnStart += BATCH_COLUMNS) {
        batches.push({
          project,
          version,
          table: table.name,
          start,
          count: Math.min(size, table.rows - start),
          columnStart,
          columns: table.columns.slice(columnStart, columnStart + BATCH_COLUMNS).map((c) => c.name),
        });
      }
    }
  }
  // First rows of every table first. Otherwise one large table takes all generators, which then wait for the same LLM call.
  return batches.sort((a, b) => a.start - b.start);
}

interface Context {
  project: string;
  ask: AskLlm;
  log: Log;
  conversation: Conversation;
  current?: Dataset;
  otherProjects?: string;
  /** In a guided chat the run stops at the schema, so the user can check it. */
  guide?: "start" | "review";
  /** An approved schema: generated as it is, without asking the model for a design. */
  approved?: Dataset;
  /** Write the rows to the hidden sample folder instead of a new version. Holds the planned schema. */
  sample?: Dataset;
  onStep: (step: Step) => void;
  onJobs: (jobs: GenerationJob[]) => void;
  /** Called once the message passed the guardrail. */
  onAccepted: (prompt: string) => void;
}

/** guardrail -> intake -> (question: stop) or research -> plan -> generate (jobs of up to JOB_ROWS rows, one after another; batches of a job in parallel) -> merger */
function buildGraph({ project, ask, log, conversation, current, otherProjects, guide, approved, sample, onStep, onJobs, onAccepted }: Context) {
  const cache: RunCache = { pools: new Map(), used: new Map(), rows: new Map(), ...(sample && { plannedRows: new Map(sample.tables.map((t) => [t.name, t.rows])) }) };

  return new StateGraph(State)
    .addNode("guardrail", async (state) => {
      onStep("guardrail");
      const lastReply = conversation.openRequests.at(-1) ?? conversation.messages.at(-1)?.text;
      const started = Date.now();
      const safe = redactPii(state.prompt);
      log("guardrail", "Personal data redacted", {
        tool: "redact_pii",
        params: { characters: state.prompt.length },
        durationMs: Date.now() - started,
        redacted: (safe.match(/\[REDACTED_/g) ?? []).length,
      });
      const design = keepSchemaOnly(safe);
      if (design !== safe) log("guardrail", "Schema taken from the script", { tool: "read_schema", params: { tables: readSqlTables(design).tables.map((t) => t.name) } });
      const prompt = isPlainDiagramRequest(design) || isPlainSchemaRequest(design) || !needsGuardrail(design) ? design : await guardrail(withLog(ask, log, "guardrail"), design, lastReply);
      onAccepted(prompt);
      return { prompt };
    })
    .addNode("understand", async ({ prompt }) => {
      onStep("intake");
      // A new schema, or a plain change to the one under review: nothing to find out, so no model call.
      if (guide === "start" || (guide === "review" && isPlainEdit(prompt))) {
        const result = plainIntake([...conversation.openRequests, prompt].join("\n"));
        log("intake", "Request is plain", { tool: "read_request", params: { tables: result.tables.map((t) => t.name) } });
        return { intake: result };
      }
      const result = await intake(withLog(ask, log, "intake"), conversation, [...conversation.openRequests, prompt], current, project, otherProjects, guide);
      log("intake", result.questions.length ? "Clarification needed" : result.reply ? "Answered without data" : "Request rewritten", { ...result });
      return { intake: result };
    })
    .addNode("research", async ({ prompt, intake }) => {
      onStep("research");
      const userWords = [...conversation.openRequests, prompt].join("\n");
      const dataset = await research(withLog(ask, log, "research"), log, intake, userWords, current, readSqlTables(userWords).tables.length ? "" : conversation.design, guide === "review" && isPlainEdit(prompt));
      const total = dataset.tables.reduce((sum, t) => sum + t.rows, 0);
      if (total > MAX_TOTAL_ROWS) throw new RejectedError(`Request needs ${total.toLocaleString("en")} rows; the limit is ${MAX_TOTAL_ROWS.toLocaleString("en")}.`);
      return { dataset };
    })
    .addNode("plan", async ({ dataset }) => {
      onStep("generate");
      const started = Date.now();
      const version = sample ? await createSample(dataset, project) : await createVersion(dataset, project);
      const batches = planBatches(dataset, project, version);
      log("planner", sample ? "Sample started" : "Version created", {
        tool: sample ? "create_sample" : "create_version",
        params: { project, rows: Object.fromEntries(dataset.tables.map((t) => [t.name, t.rows])) },
        durationMs: Date.now() - started,
        version,
        batches: batches.length,
      });
      return { version, batches };
    })
    .addNode("generate", async ({ batches }) => {
      const generateOne = async (batch: Batch): Promise<BatchResult> => {
        const result: BatchResult = { batch };
        const started = Date.now();
        const details = () => ({
          tool: "write_rows",
          params: {
            file: `${batch.version}/${batch.table}.csv`,
            firstRow: batch.start + 1,
            rows: batch.count,
            columns: `${batch.columnStart + 1}-${batch.columnStart + batch.columns.length}`,
          },
          durationMs: Date.now() - started,
        });
        try {
          await generateBatch(withLog(ask, log, "generator"), batch, cache);
          log("generator", "Rows written", details());
        } catch (error) {
          // Record the failure so the other batches can still finish.
          result.error = errorText(error);
          log("generator", "Batch failed", { ...details(), error: result.error });
        }
        return result;
      };
      const groups = planJobs(batches);
      const jobs: GenerationJob[] = groups.map((group, i) => ({
        index: i + 1,
        rows: group.reduce((sum, b) => sum + (b.columnStart === 0 ? b.count : 0), 0),
        status: "queued",
      }));
      const report = () => groups.length > 1 && onJobs(jobs.map((j) => ({ ...j })));
      if (groups.length > 1) log("planner", "Run split into jobs", { tool: "plan_jobs", params: { jobs: groups.length, rowsPerJob: JOB_ROWS } });
      report();
      const results: BatchResult[] = [];
      for (const [i, group] of groups.entries()) {
        if (i > 0 && JOB_PAUSE_MS > 0) await new Promise((resolve) => setTimeout(resolve, JOB_PAUSE_MS));
        jobs[i].status = "generating";
        report();
        const done: BatchResult[] = [];
        await inParallel(group, PARALLEL_GENERATORS, async (batch) => void done.push(await generateOne(batch)));
        const failed = done.filter((r) => r.error).length;
        jobs[i] = { ...jobs[i], status: failed === done.length ? "failed" : "generated", ...(failed && { failed }) };
        if (groups.length > 1) log("planner", failed ? `Job ${i + 1} finished with failures` : `Job ${i + 1} generated`, { tool: "run_job", params: { job: i + 1, of: groups.length, rows: jobs[i].rows, failedBatches: failed } });
        report();
        results.push(...done);
      }
      return { results };
    })
    .addNode("merger", async ({ dataset, version, batches, results }) => {
      const failed = new Set(results.flatMap((r) => (r.error ? [partName(r.batch)] : [])));
      const merged = await Promise.all(
        dataset.tables.map(async (table): Promise<MergeResult> => {
          const { name } = table;
          const started = Date.now();
          const parts = batches.filter((b) => b.table === name);
          const result = await mergeTable(table, parts, failed).catch((error) => ({
            written: 0,
            errors: [`${name}: could not be merged. ${errorText(error)}`],
          }));
          log("merger", result.errors.length ? "Merge failed" : "Parts merged", {
            tool: "merge_parts",
            params: { file: `${version}/${name}.csv`, parts: parts.length, rows: result.written },
            durationMs: Date.now() - started,
            ...(result.errors.length && { error: result.errors.join("\n") }),
          });
          return { table: name, ...result };
        }),
      );
      await removeParts(project, version).catch((error) => log("merger", "Cleanup failed", { error: errorText(error) }));
      return { merged };
    })
    .addConditionalEdges(START, () => (approved ? "plan" : "guardrail"), ["plan", "guardrail"])
    .addEdge("guardrail", "understand")
    .addConditionalEdges("understand", ({ intake }) => (intake.reply || intake.questions.length ? END : "research"), ["research", END])
    .addConditionalEdges("research", () => (guide ? END : "plan"), ["plan", END])
    .addEdge("plan", "generate")
    .addEdge("generate", "merger")
    .addEdge("merger", END)
    .compile();
}

/**
 * Picks the diagram the user asked for, or the one that suits the content. ER diagrams of real tables are
 * drawn by code, so they are exact; block and data flow diagrams of real tables are drawn by the model from
 * the schema. Tables that only exist in an attached .sql file or an earlier proposal are drawn the same way.
 * Proposals and architecture come from intake. A failed drawing never fails the run.
 */
async function drawDiagram(ask: AskLlm, log: Log, { intent, showDiagram, diagramKind, mermaid, request, tables }: Intake, prompt: string, dataset: { tables: DrawnTable[] } | undefined, design: string): Promise<string | undefined> {
  const wanted = intent === "show_schema" || (intent === "create" && (showDiagram || diagramKind !== null));
  let diagram: string | null | undefined = null;
  if (!dataset && diagramKind && diagramKind !== "er") {
    const proposed = readErTables(cleanMermaid(design, "er") ?? "");
    if (proposed.length) dataset = { tables: proposed };
  }
  if (intent === "propose" || intent === "architecture") {
    diagram = cleanMermaid(mermaid, diagramKind) ?? (diagramKind === "block" && dataset ? tableBlocks(dataset) : mermaid);
  } else if (wanted && !dataset) {
    // Nothing was created yet: an earlier proposal, what the model drew, or at least the tables it found.
    const found = tables.filter((t) => t.columns.length).map((t) => ({ name: t.name, columns: t.columns.map((c) => ({ name: c.name, type: "column" })) }));
    diagram = cleanMermaid(design, "er") ?? cleanMermaid(mermaid, diagramKind) ?? (found.length ? schemaDiagram({ tables: found }) : null);
  } else if (wanted && dataset) {
    const kind = diagramKind ?? "er";
    if (kind !== "er") {
      diagram = await drawWithModel(withLog(ask, log, "diagram"), kind, dataset, request || prompt).catch((error) => {
        log("diagram", "Diagram failed", { error: errorText(error) });
        return null;
      });
    }
    diagram ??= kind === "block" ? tableBlocks(dataset) : schemaDiagram(dataset); // the exact tables are better than nothing
  }
  if (!diagram) return undefined;
  log("orchestrator", "Diagram drawn", { tool: "draw_diagram", params: { intent, kind: diagramKind }, diagram });
  return diagram;
}

export interface RunResult {
  project: string;
  version: string;
  tables: { name: string; requestedRows: number; writtenRows: number }[];
  errors: string[];
}

type Answer = { reply: string; diagram?: string; records?: Records[]; sql?: string; emails?: Email[] };
/** A step of a guided chat. `intro` says what is shown, such as the schema; then comes the question. */
type GuideStep = { question: string; questions: Question[]; intro?: string; guide: GuideStage; diagram?: string; records?: Records[]; sql?: string };

const nameTables = (dataset: Dataset) => dataset.tables.map((t) => `\`${t.name}\``).join(", ");

/**
 * Handles one user message. Returns a question when more input is needed; the user's
 * answer is then simply the next message, because the conversation is stored on disk.
 * Returns a reply when the message asks for no data, such as "thanks".
 */
export async function runPipeline(
  { project, prompt, files = [], runId = "", version, otherProjects, guided = false }: RunInput,
  ask: AskLlm = askModel,
  { onStep = () => {}, onLog, onJobs = () => {} }: RunEvents = {},
): Promise<{ question: string; questions: Question[] } | GuideStep | Answer | { result: RunResult; diagram?: string }> {
  const log = createLog(project, runId, onLog);
  log("orchestrator", "Run started", { project });
  for (const file of files) log("orchestrator", "Attachment read", { tool: "extract_file", params: file });
  let conversation: Conversation | undefined;
  let accepted: string | undefined;

  try {
    await compactionDone(project);
    conversation = await readConversation(project);
    const save = (changes: Partial<Conversation>) => saveConversation(project, (conversation = { ...conversation!, ...changes }));
    // Started from a card, or by asking for a schema.
    const latest = await readLatestSchema(project);
    const asked = conversation.openRequests.filter((r) => !r.startsWith("(")); // "create a schema", then "for a clinic"
    const starts = guided || (!conversation.guide?.draft && (asksForNewSchema(prompt, !!latest) || (!latest && asked.length > 0 && asksForNewSchema([...asked, prompt].join(" ")))));
    if (starts) await save({ guide: { stage: "schema", draft: null } });
    const guide = conversation.guide;
    const draft = guide?.draft ?? undefined;
    const current = draft ?? (guide ? undefined : latest); // a new schema does not change the old one
    // Chats from before `design` existed have the attached SQL in their messages.
    if (!current && !conversation.design) conversation.design = readSqlTables(conversation.messages.map((m) => m.text).join("\n")).sql;
    const run = (options: Pick<Context, "guide" | "approved" | "sample"> = {}) =>
      buildGraph({
        project, ask, log, conversation: conversation!, onStep, onJobs,
        current, otherProjects, ...options,
        onAccepted: (safePrompt) => (accepted = safePrompt),
      }).invoke({ prompt, ...(options.approved && { dataset: options.approved }) });

    /** Saves where the guided chat is and asks the question of that step. */
    const askStep = async (next: Guide & { draft: Dataset }, shown: Omit<GuideStep, "question" | "questions" | "guide"> = {}): Promise<GuideStep> => {
      await save({ guide: next });
      const question = stageQuestion(next.stage, next.draft);
      log("orchestrator", "Waiting for user", { guide: next.stage, questions: [question] });
      return { ...shown, question: question.question, questions: [question], guide: next.stage };
    };
    const showSample = async (dataset: Dataset): Promise<GuideStep> => {
      await save({ guide: { stage: "schema", draft: dataset } }); // so "try again" works after a failure
      try {
        const sample = await run({ approved: sampleOf(dataset), sample: dataset });
        const errors = [...sample.results.flatMap((r) => r.error ?? []), ...sample.merged.flatMap((m) => m.errors)];
        if (errors.length) throw new Error(`The sample rows could not be created. ${errors[0]}`);
        const records = await Promise.all(
          dataset.tables.map(async ({ name }): Promise<Records> => {
            const [columns, ...rows] = parseCsv(await readFile(path.join(versionDir(project, sample.version), `${name}.csv`), "utf8"));
            return { table: name, columns, rows, matched: rows.length, total: rows.length };
          }),
        );
        return await askStep({ stage: "sample", draft: dataset }, { intro: `Here are ${SAMPLE_ROWS} sample rows for each table.`, records });
      } finally {
        await removeSample(project);
      }
    };

    // Plain answers in a guided chat need no model.
    let approved: Dataset | undefined;
    if (guide && draft) {
      const answer = readAnswer(prompt);
      if (answer === "no") {
        log("orchestrator", "Waiting for user", { guide: guide.stage, question: CHANGE_QUESTION });
        return { question: CHANGE_QUESTION, questions: [], guide: guide.stage };
      }
      if (guide.stage === "schema" && answer === "yes") return await showSample(draft);
      if (guide.stage === "sample" && answer === "yes") return await askStep({ stage: "rows", draft });
      const count = guide.stage === "rows" ? readRowCount(prompt) : null;
      if (count === 0) return await askStep({ stage: "rows", draft }, { intro: "At least 1 row is needed." });
      if (count !== null) {
        approved = count === "planned" ? draft : scaleRows(draft, count);
        const total = totalRows(approved);
        if (total > MAX_TOTAL_ROWS) return await askStep({ stage: "rows", draft }, { intro: `That would be ${total.toLocaleString("en")} rows in total; the limit is ${MAX_TOTAL_ROWS.toLocaleString("en")}.` });
      }
    }
    let state = approved ? undefined : await run({ guide: guide ? (draft ? "review" : "start") : undefined });
    if (guide && state?.dataset && draft && guide.stage === "rows" && isSameDesign(draft, state.dataset)) {
      approved = withRowsOf(draft, state.dataset) ?? undefined; // counts per table
    }
    if (approved) {
      await save({ guide: { stage: "rows", draft: approved } });
      state = await run({ approved });
    }
    if (!state) throw new Error("Nothing to run.");

    const questions = state.intake?.questions ?? [];
    const reply = state.intake?.reply;
    if (questions.length) {
      const question = questionText(questions);
      await saveConversation(project, {
        ...conversation,
        openRequests: [...conversation.openRequests, state.prompt, `(questions asked: ${question})`],
        questionsAsked: conversation.questionsAsked + 1,
      });
      log("orchestrator", "Waiting for user", { questions });
      return { question, questions };
    }
    const request = [...conversation.openRequests, state.prompt].join("\n");
    const requests = [...conversation.openRequests, state.prompt];
    const knownTables = [...(state.dataset ?? current)?.tables ?? [], ...readSqlTables([request, conversation.design].join("\n")).tables, ...readErTables(cleanMermaid(conversation.design, "er") ?? "")].map((t) => t.name);
    // Tables of a tagged job may belong to another project.
    knownTables.push(...[...request.matchAll(/^- (\w+): \d+, /gm)].map((m) => m[1]));
    const remember = (messages: Conversation["messages"], changes: Partial<Conversation>, facts: { messages?: string[]; version?: string; tables?: string[] } = {}) => {
      const entry = createEntry(conversation!.timeline, { project, messages: requests, outcome: messages.at(-1)!.text, knownTables, ...facts });
      const updated: Conversation = { ...conversation!, ...changes, messages: [...conversation!.messages, ...messages], timeline: [...conversation!.timeline, entry] };
      return save(updated).then(() => updated);
    };
    const compactMemory = (updated: Conversation) => {
      if (updated.guide) return; // it would keep a local model busy while the user waits for the next step
      compactLater(
        project, withLog(ask, log, "memory"), updated,
        (summary) => log("memory", "Conversation compacted", { summary }),
        (error) => log("memory", "Compaction failed", { error: errorText(error) }),
      );
    };
    /** An answer to another question during a guided chat is followed by the open question again. */
    const answerWith = (answer: Answer): Answer | Promise<GuideStep> => {
      const { reply: intro, ...shown } = answer;
      return guide && draft ? askStep({ stage: guide.stage, draft }, { intro, ...shown }) : answer;
    };
    if (guide && !approved && state.dataset) {
      const { dataset } = state;
      const changed = !draft || guide.stage !== "sample" || !isSameDesign(draft, dataset);
      const intro = `Here is the ${draft ? "updated " : ""}schema with ${dataset.tables.length} ${dataset.tables.length === 1 ? "table" : "tables"}: ${nameTables(dataset)}.`;
      const updated = await remember(
        [{ role: "user", text: readSqlTables(request).rest.slice(0, MAX_REMEMBERED) }, { role: "assistant", text: changed ? `${intro} Waiting for the user to confirm it.` : "Changed the draft and made new sample rows." }],
        { openRequests: [], questionsAsked: 0, design: "", guide: { stage: "schema", draft: dataset } },
        { tables: dataset.tables.map((t) => t.name) },
      );
      if (!changed) return await showSample(dataset);
      const step = await askStep({ stage: "schema", draft: dataset }, { intro, diagram: schemaDiagram(dataset) });
      compactMemory({ ...updated, guide: conversation.guide });
      return step;
    }
    if (state.intake?.intent === "query") {
      // Reading rows is code: the model only said which ones. Nothing is generated.
      const query = state.intake.query ?? { tables: [], limit: null, random: false, filters: [], version: null };
      const started = Date.now();
      const found = await readRecords(project, { ...query, version: query.version ?? version ?? null });
      const text = describeRecords(project, found, query.random);
      log("orchestrator", text, { tool: "read_records", params: { ...query, version: found.version, rows: found.tables.map((t) => `${t.table}: ${t.rows.length}/${t.matched}`) }, durationMs: Date.now() - started });
      // The request is answered: it no longer stays open for the next message.
      const updated = await remember([{ role: "user", text: request.slice(0, MAX_REMEMBERED) }, { role: "assistant", text }], { openRequests: [], questionsAsked: 0 }, { version: found.version ?? undefined, tables: found.tables.filter((t) => t.rows.length).map((t) => t.table) });
      log("orchestrator", "Run finished", { reply: text });
      compactMemory(updated);
      return await answerWith({ reply: text, records: found.tables.filter((t) => t.rows.length) });
    }
    if (state.intake?.intent === "integration") {
      // Gmail and other connected tools: a tool-calling agent, nothing is generated.
      const started = Date.now();
      // Recipients must be real addresses: only this agent gets them back, from the current message.
      const jobs = [...prompt.matchAll(/Export job "([^"]+)"/g)].map((m) => m[1]);
      const { text, emails } = await runIntegrationAgent([...conversation.openRequests, restoreEmails(state.prompt, prompt)].join("\n"), conversation.messages, jobs);
      log("orchestrator", "Integration agent replied", { tool: "integration_agent", durationMs: Date.now() - started });
      const said = [text, ...emails.map((e) => `(${e.status} email to ${e.to.join(", ")}: "${e.subject}"${e.attachments.length ? `, attached ${e.attachments.join(", ")}` : ""})`)].join("\n");
      const updated = await remember([{ role: "user", text: request.slice(0, MAX_REMEMBERED) }, { role: "assistant", text: said }], { openRequests: [], questionsAsked: 0 });
      log("orchestrator", "Run finished", { reply: said });
      compactMemory(updated);
      return await answerWith({ reply: text, ...(emails.length && { emails }) });
    }
    if (state.intake?.intent === "sql") {
      // Only written, never run. A schema attached or proposed but not created yet works too.
      const dataset = (version && (await readSchema(project, version).catch(() => undefined))) || current;
      const attached = readSqlTables(state.prompt);
      const drawn = attached.tables.length || dataset ? attached : readSqlTables([request, conversation.design].join("\n"));
      const tables: DrawnTable[] = drawn.tables.length ? drawn.tables : dataset?.tables ?? readErTables(cleanMermaid(conversation.design, "er") ?? "");
      const earlier = conversation.messages.slice(-2).map((m) => `${m.role}: ${m.text}`).join("\n");
      const target = getTarget(project);
      const answer = tables.length
        ? await writeSql(withLog(ask, log, "sql"), describeTables(tables), tables.map((t) => t.name), `${earlier && `Earlier messages, only to understand words such as "that":\n${earlier}\n\nWrite the SQL for:\n`}${drawn.tables.length ? drawn.rest : request}`, databaseFor(drawn.sql, target && PRODUCTS[target.dialect]))
        : { sql: "", explanation: "There are no tables yet. Describe the tables you need, or attach a .sql file, and I can write the query." };
      const text = [answer.explanation, answer.sql].filter(Boolean).join("\n");
      const updated = await remember([{ role: "user", text: attached.rest.slice(0, MAX_REMEMBERED) }, { role: "assistant", text }], { openRequests: [], questionsAsked: 0, design: attached.sql || conversation.design }, { tables: tables.map((t) => t.name).filter((t) => new RegExp(`\\b${t}\\b`, "i").test(answer.sql)) });
      log("orchestrator", "Run finished", { reply: text });
      compactMemory(updated);
      return await answerWith({ reply: answer.explanation, ...(answer.sql && { sql: answer.sql }) });
    }
    if (reply) {
      const { intent } = state.intake;
      const attached = readSqlTables(state.prompt);
      const earlier = attached.tables.length || current ? attached : readSqlTables([...conversation.openRequests, conversation.design].join("\n"));
      const diagram = await drawDiagram(ask, log, state.intake, state.prompt, earlier.tables.length ? earlier : current, conversation.design);
      const proposed = intent === "propose" && diagram?.startsWith("erDiagram") ? diagram : "";
      const answer = intent === "show_schema" && !diagram ? "There is no schema yet. Describe the tables you need, or attach a .sql file." : reply;
      // Remembered, so "create it" works after a proposed design. An open request stays open.
      const updated = await remember(
        [
          { role: "user", text: attached.rest.slice(0, MAX_REMEMBERED) },
          { role: "assistant", text: diagram && intent === "propose" && !proposed ? `${answer}\n${diagram}` : diagram ? `${answer} (diagram shown)` : answer },
        ],
        { design: proposed || attached.sql || conversation.design },
        // An open request stays open and is logged when it is done.
        { messages: [state.prompt], tables: [...attached.tables, ...readErTables(proposed)].map((t) => t.name) },
      );
      log("orchestrator", "Run finished", { reply: answer });
      compactMemory(updated);
      return await answerWith({ reply: answer, diagram });
    }

    const result: RunResult = {
      project,
      version: state.version,
      tables: state.dataset.tables.map((t) => ({
        name: t.name,
        requestedRows: t.rows,
        writtenRows: state.merged.find((m) => m.table === t.name)!.written,
      })),
      errors: [...state.results.flatMap((r) => (r.error ? [r.error] : [])), ...state.merged.flatMap((m) => m.errors)],
    };
    const summary = `Created ${result.version}: ${result.tables.map((t) => `${t.name} ${t.writtenRows} rows`).join(", ")}`;
    const updated = await remember(
      [{ role: "user", text: readSqlTables(request).rest.slice(0, MAX_REMEMBERED) }, { role: "assistant", text: summary }],
      { openRequests: [], questionsAsked: 0, design: "", guide: null }, // the tables are in schema.json now
      { version: result.version, tables: result.tables.map((t) => t.name) },
    );
    const diagram = guide ? undefined : await drawDiagram(ask, log, state.intake, state.prompt, state.dataset, "");
    log("orchestrator", "Run finished", { ...result });
    compactMemory(updated);
    return { result, diagram };
  } catch (error) {
    log("orchestrator", error instanceof RejectedError ? "Run rejected" : "Run failed", { error: errorText(error) });
    // Keep an accepted request open, so the user can follow up with "use fewer rows".
    if (conversation && accepted !== undefined) {
      await saveConversation(project, {
        ...conversation,
        openRequests: [...conversation.openRequests, accepted, `(not created: ${errorText(error).slice(0, 200)})`],
      });
    }
    throw error;
  }
}
