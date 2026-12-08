import { Annotation, END, Send, START, StateGraph } from "@langchain/langgraph";
import { generateBatch, type Batch, type RunCache } from "./generator.js";
import { guardrail, RejectedError } from "./guardrail.js";
import { askOpenAi, type AskLlm } from "./llm.js";
import { research } from "./research.js";
import type { Dataset } from "./schema.js";
import { createVersion, readSchema } from "./storage.js";

const BATCH_ROWS = 1000;
const MAX_TOTAL_ROWS = 100_000;
const PARALLEL_GENERATORS = 5;

export type Step = "guardrail" | "research" | "generate";

export interface BatchResult {
  table: string;
  written: number;
  error?: string;
}

const State = Annotation.Root({
  prompt: Annotation<string>,
  /** Set by the caller to add a version to an existing project. */
  project: Annotation<string | undefined>,
  version: Annotation<string>,
  dataset: Annotation<Dataset>,
  batches: Annotation<Batch[]>,
  results: Annotation<BatchResult[]>({ reducer: (a, b) => a.concat(b), default: () => [] }),
});

export function planBatches(dataset: Dataset, project: string, version: string): Batch[] {
  return dataset.tables.flatMap((table) =>
    Array.from({ length: Math.ceil(table.rows / BATCH_ROWS) }, (_, i) => ({
      project,
      version,
      table: table.name,
      start: i * BATCH_ROWS,
      count: Math.min(BATCH_ROWS, table.rows - i * BATCH_ROWS),
    })),
  );
}

/** guardrail -> research -> plan -> generators in parallel, one per batch */
function buildGraph(ask: AskLlm, onStep: (step: Step) => void) {
  const cache: RunCache = { pools: new Map(), used: new Map() };

  return new StateGraph(State)
    .addNode("guardrail", async ({ prompt }) => {
      onStep("guardrail");
      return { prompt: await guardrail(ask, prompt) };
    })
    .addNode("research", async ({ prompt, project }) => {
      onStep("research");
      const dataset = await research(ask, prompt, project ? await readSchema(project) : undefined);
      const total = dataset.tables.reduce((sum, t) => sum + t.rows, 0);
      if (total > MAX_TOTAL_ROWS) throw new RejectedError(`Request needs ${total} rows; the limit is ${MAX_TOTAL_ROWS}.`);
      return { dataset };
    })
    .addNode("plan", async ({ dataset, project }) => {
      onStep("generate");
      const created = await createVersion(dataset, project);
      return { ...created, batches: planBatches(dataset, created.project, created.version) };
    })
    .addNode("generator", async (input) => {
      const batch = input as unknown as Batch; // Send passes a Batch instead of the graph state
      const result: BatchResult = { table: batch.table, written: 0 };
      try {
        await generateBatch(ask, batch, cache);
        result.written = batch.count;
      } catch (error) {
        // Record the failure so the other batches can still finish.
        result.error = error instanceof Error ? error.message : String(error);
      }
      return { results: [result] };
    })
    .addEdge(START, "guardrail")
    .addEdge("guardrail", "research")
    .addEdge("research", "plan")
    .addConditionalEdges("plan", ({ batches }) => batches.map((b) => new Send("generator", b)), ["generator"])
    .addEdge("generator", END)
    .compile();
}

export async function runPipeline(
  input: { prompt: string; project?: string },
  ask: AskLlm = askOpenAi,
  onStep: (step: Step) => void = () => {},
) {
  const state = await buildGraph(ask, onStep).invoke(input, { maxConcurrency: PARALLEL_GENERATORS });
  return {
    project: state.project!,
    version: state.version,
    tables: state.dataset.tables.map((t) => ({
      name: t.name,
      requestedRows: t.rows,
      writtenRows: state.results.filter((r) => r.table === t.name).reduce((sum, r) => sum + r.written, 0),
    })),
    errors: state.results.flatMap((r) => (r.error ? [r.error] : [])),
  };
}
