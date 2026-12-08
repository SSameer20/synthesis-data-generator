import { randomUUID } from "node:crypto";
import { RejectedError } from "./guardrail.js";
import { askOpenAi } from "./llm.js";
import { runPipeline, type RunResult, type Step } from "./orchestrator.js";

type Run =
  | { status: "running"; step: Step }
  /** Waiting for the user: send the answer as a new run on the same project. */
  | { status: "needs_input"; question: string }
  /** "partial" means some batches failed, so foreign keys may point to missing rows. */
  | { status: "done" | "partial"; result: RunResult }
  | { status: "rejected" | "failed"; error: string };

// In memory only: run status is lost on restart, project files are not.
const runs = new Map<string, Run>();
const busyProjects = new Set<string>();

export const getRun = (id: string) => runs.get(id);

/** A busy project cannot start another run or be renamed. */
export const isBusy = (project: string) => busyProjects.has(project);

/** Starts the pipeline in the background and returns an id to poll. */
export function startRun(project: string, prompt: string): string {
  const id = randomUUID();
  busyProjects.add(project);
  runs.set(id, { status: "running", step: "guardrail" });
  runPipeline({ project, prompt, runId: id }, askOpenAi, (step) => runs.set(id, { status: "running", step }))
    .then(
      (outcome): Run =>
        "question" in outcome
          ? { status: "needs_input", question: outcome.question }
          : { status: outcome.result.errors.length ? "partial" : "done", result: outcome.result },
      (error): Run => {
        if (error instanceof RejectedError) return { status: "rejected", error: error.message };
        console.error(`Run ${id} failed`, error);
        return { status: "failed", error: error instanceof Error ? error.message : String(error) };
      },
    )
    .then((run) => {
      // Free the project before reporting, so an instant follow-up is accepted.
      busyProjects.delete(project);
      runs.set(id, run);
    });
  return id;
}
