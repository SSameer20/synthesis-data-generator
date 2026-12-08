import { appendFileSync } from "node:fs";
import path from "node:path";
import type { AskLlm, LlmUsage } from "./llm.js";
import { projectDir } from "./storage.js";

const MAX_TEXT = 4000;

export interface LogEntry {
  time: string;
  runId: string;
  agent: string;
  event: string;
  /** LLM calls have `model`; tool calls have `tool` and `params`. */
  data: Record<string, unknown>;
}

/** Adds one line to the project's logs.jsonl. Only pass text that went through PII redaction. */
export type Log = (agent: string, event: string, data?: Record<string, unknown>) => void;

const shorten = (_key: string, value: unknown) =>
  typeof value === "string" && value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}... (${value.length} characters)` : value;

export function createLog(project: string, runId: string, onEntry: (entry: LogEntry) => void = () => {}): Log {
  const file = path.join(projectDir(project), "logs.jsonl");
  return (agent, event, data = {}) => {
    const entry: LogEntry = { time: new Date().toISOString(), runId, agent, event, data };
    try {
      // Synchronous, so lines from parallel generators stay whole and in order.
      appendFileSync(file, JSON.stringify(entry, shorten) + "\n");
      onEntry(entry);
    } catch (error) {
      console.error("Could not write log", error); // logging must never break a run
    }
  };
}

/** Wraps the LLM so each call is logged with its input, output, tokens and duration. */
export function withLog(ask: AskLlm, log: Log, agent: string): AskLlm {
  return async (schema, system, user) => {
    const started = Date.now();
    let usage: LlmUsage | undefined;
    const details = () => ({ durationMs: Date.now() - started, ...usage, instructions: system, input: user });
    try {
      const output = await ask(schema, system, user, (u) => (usage = u));
      log(agent, "LLM call", { ...details(), output: JSON.stringify(output) });
      return output;
    } catch (error) {
      log(agent, "LLM call failed", { ...details(), error: String(error) });
      throw error;
    }
  };
}
