import { randomUUID } from "node:crypto";
import { RejectedError } from "./guardrail.js";
import { askOpenAi } from "./llm.js";
import { runPipeline, type Step } from "./orchestrator.js";

type Run =
  | { status: "running"; step: Step }
  /** "partial" means some batches failed, so foreign keys may point to missing rows. */
  | { status: "done" | "partial"; result: Awaited<ReturnType<typeof runPipeline>> }
  | { status: "rejected" | "failed"; error: string };

// In memory only: run status is lost on restart, generated files are not.
const runs = new Map<string, Run>();

export const getRun = (id: string) => runs.get(id);

/** Starts the pipeline in the background and returns an id to poll. */
export function startRun(input: { prompt: string; project?: string }): string {
  const id = randomUUID();
  runs.set(id, { status: "running", step: "guardrail" });
  runPipeline(input, askOpenAi, (step) => runs.set(id, { status: "running", step })).then(
    (result) => runs.set(id, { status: result.errors.length ? "partial" : "done", result }),
    (error) => {
      if (error instanceof RejectedError) {
        runs.set(id, { status: "rejected", error: error.message });
        return;
      }
      console.error(`Run ${id} failed`, error);
      runs.set(id, { status: "failed", error: error instanceof Error ? error.message : String(error) });
    },
  );
  return id;
}
