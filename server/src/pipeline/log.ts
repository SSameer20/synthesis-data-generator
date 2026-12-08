import { appendFileSync } from "node:fs";
import path from "node:path";
import type { AskLlm, LlmUsage } from "./llm.js";
import { projectDir } from "./storage.js";

const MAX_TEXT = 4000;

/** Adds one line to the project's logs.jsonl. Only pass text that went through PII redaction. */
export type Log = (agent: string, event: string, data?: Record<string, unknown>) => void;

const shorten = (_key: string, value: unknown) =>
  typeof value === "string" && value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}... (${value.length} characters)` : value;

export function createLog(project: string, runId: string): Log {
  const file = path.join(projectDir(project), "logs.jsonl");
  return (agent, event, data = {}) => {
    try {
      // Synchronous, so lines from parallel generators stay whole and in order.
      appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), runId, agent, event, data }, shorten) + "\n");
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
    try {
      const output = await ask(schema, system, user, (u) => (usage = u));
      log(agent, "LLM call", { durationMs: Date.now() - started, ...usage, input: user, output: JSON.stringify(output) });
      return output;
    } catch (error) {
      log(agent, "LLM call failed", { durationMs: Date.now() - started, ...usage, input: user, error: String(error) });
      throw error;
    }
  };
}
