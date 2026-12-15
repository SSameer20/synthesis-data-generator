import { Annotation, END, Send, START, StateGraph } from "@langchain/langgraph";
import { describeRecords, readRecords, type Records } from "./records.js";
import { compactionDone, compactLater, readConversation, saveConversation, type Conversation } from "./conversation.js";
import { cleanMermaid, drawWithModel, readErTables, schemaDiagram, tableBlocks } from "./diagram.js";
import { BATCH_COLUMNS, generateBatch, type Batch, type RunCache } from "./generator.js";
import { guardrail, redactPii, RejectedError } from "./guardrail.js";
import { intake, isPlainDiagramRequest, questionText, type Intake, type Question } from "./intake.js";
import { askModel, type AskLlm } from "./llm.js";
import { createLog, withLog, type Log, type LogEntry } from "./log.js";
import { mergeTable, partName, removeParts } from "./merger.js";
import { research } from "./research.js";
import type { Dataset } from "./schema.js";
import { readSqlTables, type DrawnTable } from "./sql-tables.js";
import { createEntry } from "./timeline.js";
import { writeSql } from "./sql-query.js";
import { createVersion, readLatestSchema, readSchema } from "./storage.js";

const BATCH_ROWS = 1000;
/** Large tables use larger batches: a part per 1000 rows would mean thousands of graph steps, files and log lines. */
const MAX_BATCH_ROWS = 20_000;
const BATCHES_PER_TABLE = 50;
const MAX_TOTAL_ROWS = Number(process.env.MAX_ROWS) || 5_000_000;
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
}

interface RunEvents {
  onStep?: (step: Step) => void;
  onLog?: (entry: LogEntry) => void;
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
  onStep: (step: Step) => void;
  /** Called once the message passed the guardrail. */
  onAccepted: (prompt: string) => void;
}

/** guardrail -> intake -> (question: stop) or research -> plan -> generators in parallel, one per batch -> merger */
function buildGraph({ project, ask, log, conversation, current, otherProjects, onStep, onAccepted }: Context) {
  const cache: RunCache = { pools: new Map(), used: new Map(), rows: new Map() };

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
      const prompt = isPlainDiagramRequest(safe) ? safe : await guardrail(withLog(ask, log, "guardrail"), safe, lastReply);
      onAccepted(prompt);
      return { prompt };
    })
    .addNode("understand", async ({ prompt }) => {
      onStep("intake");
      const result = await intake(withLog(ask, log, "intake"), conversation, [...conversation.openRequests, prompt], current, project, otherProjects);
      log("intake", result.questions.length ? "Clarification needed" : result.reply ? "Answered without data" : "Request rewritten", { ...result });
      return { intake: result };
    })
    .addNode("research", async ({ prompt, intake }) => {
      onStep("research");
      const userWords = [...conversation.openRequests, prompt].join("\n");
      const dataset = await research(withLog(ask, log, "research"), log, intake, userWords, current, readSqlTables(userWords).tables.length ? "" : conversation.design);
      const total = dataset.tables.reduce((sum, t) => sum + t.rows, 0);
      if (total > MAX_TOTAL_ROWS) throw new RejectedError(`Request needs ${total.toLocaleString("en")} rows; the limit is ${MAX_TOTAL_ROWS.toLocaleString("en")}.`);
      return { dataset };
    })
    .addNode("plan", async ({ dataset }) => {
      onStep("generate");
      const started = Date.now();
      const version = await createVersion(dataset, project);
      const batches = planBatches(dataset, project, version);
      log("planner", "Version created", {
        tool: "create_version",
        params: { project, rows: Object.fromEntries(dataset.tables.map((t) => [t.name, t.rows])) },
        durationMs: Date.now() - started,
        version,
        batches: batches.length,
      });
      return { version, batches };
    })
    .addNode("generator", async (input) => {
      const batch = input as unknown as Batch; // Send passes a Batch instead of the graph state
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
      return { results: [result] };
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
    .addEdge(START, "guardrail")
    .addEdge("guardrail", "understand")
    .addConditionalEdges("understand", ({ intake }) => (intake.reply || intake.questions.length ? END : "research"), ["research", END])
    .addEdge("research", "plan")
    .addConditionalEdges("plan", ({ batches }) => batches.map((b) => new Send("generator", b)), ["generator"])
    .addEdge("generator", "merger")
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

/**
 * Handles one user message. Returns a question when more input is needed; the user's
 * answer is then simply the next message, because the conversation is stored on disk.
 * Returns a reply when the message asks for no data, such as "thanks".
 */
export async function runPipeline(
  { project, prompt, files = [], runId = "", version, otherProjects }: RunInput,
  ask: AskLlm = askModel,
  { onStep = () => {}, onLog }: RunEvents = {},
): Promise<{ question: string; questions: Question[] } | { reply: string; diagram?: string; records?: Records[]; sql?: string } | { result: RunResult; diagram?: string }> {
  const log = createLog(project, runId, onLog);
  log("orchestrator", "Run started", { project });
  for (const file of files) log("orchestrator", "Attachment read", { tool: "extract_file", params: file });
  let conversation: Conversation | undefined;
  let accepted: string | undefined;

  try {
    await compactionDone(project);
    conversation = await readConversation(project);
    const current = await readLatestSchema(project);
    // Chats from before `design` existed have the attached SQL in their messages.
    if (!current && !conversation.design) conversation.design = readSqlTables(conversation.messages.map((m) => m.text).join("\n")).sql;
    const graph = buildGraph({
      project, ask, log, conversation, onStep,
      current, otherProjects,
      onAccepted: (safePrompt) => (accepted = safePrompt),
    });
    const state = await graph.invoke({ prompt }, { maxConcurrency: PARALLEL_GENERATORS });

    const { questions, reply } = state.intake;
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
      return saveConversation(project, updated).then(() => updated);
    };
    const compactMemory = (updated: Conversation) =>
      compactLater(
        project, withLog(ask, log, "memory"), updated,
        (summary) => log("memory", "Conversation compacted", { summary }),
        (error) => log("memory", "Compaction failed", { error: errorText(error) }),
      );
    if (state.intake.intent === "query") {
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
      return { reply: text, records: found.tables.filter((t) => t.rows.length) };
    }
    if (state.intake.intent === "sql") {
      // Only written, never run. A schema attached or proposed but not created yet works too.
      const dataset = (version && (await readSchema(project, version).catch(() => undefined))) || current;
      const attached = readSqlTables(state.prompt);
      const drawn = attached.tables.length || dataset ? attached : readSqlTables([request, conversation.design].join("\n"));
      const tables: DrawnTable[] = drawn.tables.length ? drawn.tables : dataset?.tables ?? readErTables(cleanMermaid(conversation.design, "er") ?? "");
      const earlier = conversation.messages.slice(-2).map((m) => `${m.role}: ${m.text}`).join("\n");
      const answer = tables.length
        ? await writeSql(withLog(ask, log, "sql"), describeTables(tables), tables.map((t) => t.name), `${earlier && `Earlier messages, only to understand words such as "that":\n${earlier}\n\nWrite the SQL for:\n`}${drawn.tables.length ? drawn.rest : request}`)
        : { sql: "", explanation: "There are no tables yet. Describe the tables you need, or attach a .sql file, and I can write the query." };
      const text = [answer.explanation, answer.sql].filter(Boolean).join("\n");
      const updated = await remember([{ role: "user", text: attached.rest.slice(0, MAX_REMEMBERED) }, { role: "assistant", text }], { openRequests: [], questionsAsked: 0, design: attached.sql || conversation.design }, { tables: tables.map((t) => t.name).filter((t) => new RegExp(`\\b${t}\\b`, "i").test(answer.sql)) });
      log("orchestrator", "Run finished", { reply: text });
      compactMemory(updated);
      return { reply: answer.explanation, ...(answer.sql && { sql: answer.sql }) };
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
      return { reply: answer, diagram };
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
      { openRequests: [], questionsAsked: 0, design: "" }, // the tables are in schema.json now
      { version: result.version, tables: result.tables.map((t) => t.name) },
    );
    const diagram = await drawDiagram(ask, log, state.intake, state.prompt, state.dataset, "");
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
