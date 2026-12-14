import { Annotation, END, Send, START, StateGraph } from "@langchain/langgraph";
import { describeRecords, readRecords, type Records } from "./records.js";
import { compact, readConversation, saveConversation, type Conversation } from "./conversation.js";
import { cleanMermaid, drawWithModel, schemaDiagram } from "./diagram.js";
import { BATCH_COLUMNS, generateBatch, type Batch, type RunCache } from "./generator.js";
import { guardrail, redactPii, RejectedError } from "./guardrail.js";
import { intake, questionText, type Intake, type Question } from "./intake.js";
import { askModel, type AskLlm } from "./llm.js";
import { createLog, withLog, type Log, type LogEntry } from "./log.js";
import { mergeTable, partName, removeParts } from "./merger.js";
import { research } from "./research.js";
import type { Dataset } from "./schema.js";
import { createVersion, readLatestSchema } from "./storage.js";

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
  onStep: (step: Step) => void;
  /** Called once the message passed the guardrail. */
  onAccepted: (prompt: string) => void;
}

/** guardrail -> intake -> (question: stop) or research -> plan -> generators in parallel, one per batch -> merger */
function buildGraph({ project, ask, log, conversation, current, onStep, onAccepted }: Context) {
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
      const prompt = await guardrail(withLog(ask, log, "guardrail"), safe, lastReply);
      onAccepted(prompt);
      return { prompt };
    })
    .addNode("understand", async ({ prompt }) => {
      onStep("intake");
      const result = await intake(withLog(ask, log, "intake"), conversation, [...conversation.openRequests, prompt], current);
      log("intake", result.questions.length ? "Clarification needed" : result.reply ? "Answered without data" : "Request rewritten", { ...result });
      return { intake: result };
    })
    .addNode("research", async ({ prompt, intake }) => {
      onStep("research");
      const userWords = [...conversation.openRequests, prompt].join("\n");
      const dataset = await research(withLog(ask, log, "research"), log, intake, userWords, current);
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
 * the schema. Proposals and architecture come from intake. A failed drawing never fails the run.
 */
async function drawDiagram(ask: AskLlm, log: Log, { intent, showDiagram, diagramKind, mermaid, request }: Intake, prompt: string, dataset?: Dataset): Promise<string | undefined> {
  const wanted = intent === "show_schema" || (intent === "create" && (showDiagram || diagramKind !== null));
  let diagram: string | null | undefined = null;
  if (intent === "propose" || intent === "architecture") {
    diagram = cleanMermaid(mermaid, diagramKind) ?? mermaid;
  } else if (wanted && dataset) {
    const kind = diagramKind ?? "er";
    if (kind !== "er") {
      diagram = await drawWithModel(withLog(ask, log, "diagram"), kind, dataset, request || prompt).catch((error) => {
        log("diagram", "Diagram failed", { error: errorText(error) });
        return null;
      });
    }
    diagram ??= schemaDiagram(dataset); // the exact tables are better than nothing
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
  { project, prompt, files = [], runId = "", version }: RunInput,
  ask: AskLlm = askModel,
  { onStep = () => {}, onLog }: RunEvents = {},
): Promise<{ question: string; questions: Question[] } | { reply: string; diagram?: string; records?: Records[] } | { result: RunResult; diagram?: string }> {
  const log = createLog(project, runId, onLog);
  log("orchestrator", "Run started", { project });
  for (const file of files) log("orchestrator", "Attachment read", { tool: "extract_file", params: file });
  let conversation: Conversation | undefined;
  let accepted: string | undefined;

  try {
    conversation = await readConversation(project);
    const current = await readLatestSchema(project);
    const graph = buildGraph({
      project, ask, log, conversation, onStep,
      current,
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
    if (state.intake.intent === "query") {
      // Reading rows is code: the model only said which ones. Nothing is generated.
      const query = state.intake.query ?? { tables: [], limit: null, random: false, filters: [], version: null };
      const started = Date.now();
      const found = await readRecords(project, { ...query, version: query.version ?? version ?? null });
      const text = describeRecords(project, found, query.random);
      log("orchestrator", text, { tool: "read_records", params: { ...query, version: found.version, rows: found.tables.map((t) => `${t.table}: ${t.rows.length}/${t.matched}`) }, durationMs: Date.now() - started });
      // The request is answered: it no longer stays open for the next message.
      await saveConversation(project, {
        ...conversation,
        openRequests: [],
        messages: [...conversation.messages, { role: "user", text: [...conversation.openRequests, state.prompt].join("\n").slice(0, MAX_REMEMBERED) }, { role: "assistant", text }],
      });
      log("orchestrator", "Run finished", { reply: text });
      return { reply: text, records: found.tables.filter((t) => t.rows.length) };
    }
    if (reply) {
      const diagram = await drawDiagram(ask, log, state.intake, state.prompt, current);
      // Remembered, so "create it" works after a proposed design. An open request stays open.
      await saveConversation(project, {
        ...conversation,
        messages: [
          ...conversation.messages,
          { role: "user", text: state.prompt.slice(0, MAX_REMEMBERED) },
          { role: "assistant", text: diagram && state.intake.intent === "propose" ? `${reply}\n${diagram}` : reply },
        ],
      });
      log("orchestrator", "Run finished", { reply });
      return { reply, diagram };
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
    const updated: Conversation = {
      ...conversation,
      messages: [
        ...conversation.messages,
        { role: "user", text: [...conversation.openRequests, state.prompt].join("\n").slice(0, MAX_REMEMBERED) },
        { role: "assistant", text: summary },
      ],
      openRequests: [],
      questionsAsked: 0,
    };
    await saveConversation(project, updated);
    try {
      const compacted = await compact(withLog(ask, log, "memory"), updated);
      if (compacted !== updated) {
        await saveConversation(project, compacted);
        log("memory", "Conversation compacted", { summary: compacted.summary });
      }
    } catch (error) {
      log("memory", "Compaction failed", { error: errorText(error) }); // the data is fine; try again next run
    }
    const diagram = await drawDiagram(ask, log, state.intake, state.prompt, state.dataset);
    log("orchestrator", "Run finished", { ...result });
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
