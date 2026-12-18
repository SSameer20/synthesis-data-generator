import { ChatOllama } from "@langchain/ollama";
import type { LlmConfig } from "../settings.js";

// Ollama's own API: its OpenAI-compatible one ignores `think`, and thinking models then think about everything.

const rootUrl = (baseUrl: string) => baseUrl.replace(/\/v1$/, "");

const known = new Map<string, boolean>();

/** Whether the local server is Ollama rather than LM Studio, llama.cpp or vLLM. Asked once per address. */
export async function isOllama(baseUrl: string): Promise<boolean> {
  const cached = known.get(baseUrl);
  if (cached !== undefined) return cached;
  try {
    const res = await fetch(`${rootUrl(baseUrl)}/api/version`, { signal: AbortSignal.timeout(5000) });
    const body = (await res.json().catch(() => null)) as { version?: unknown } | null;
    const found = res.ok && typeof body?.version === "string";
    known.set(baseUrl, found);
    return found;
  } catch {
    return false; // not running: the request itself reports that, and the next one asks again
  }
}

/** Work that needs several steps of reasoning: finding causes, weighing options, optimizing. */
const COMPLEX = [
  /\broot[- ]causes?\b/,
  /\b(diagnos(e|ing)|troubleshoot(ing)?|debug(ging)?|investigat(e|ing))\b/,
  /\b(analy[sz](e|ing)|explain|understand|find out|figure out)\b.*\b(fail(s|ed|ing|ures?)?|errors?|crash(es|ed)?|outages?|deadlocks?|bottlenecks?|slow(ness|er)?|incidents?)\b/,
  /\bwhy\b.*\b(fail(s|ed|ing|ures?)?|errors?|crash(es|ed)?|slow(er)?|missing|wrong|not|stuck|reject(ed)?|deadlocks?)\b/,
  /\b(optimi[sz](e|ing)|tun(e|ing)|speed up|rewrite)\b.*\b(quer(y|ies)|sql|joins?|index(es)?|performance|database|schema)\b/,
  /\b(trade-?offs?|pros and cons)\b/,
  /\b(step by step|think (hard|carefully|deeply))\b/,
];

/** Asking for data or a listing. Its words describe the data: "500 incidents with a root cause" needs no reasoning. */
const SIMPLE = /\b(generate|create|make|add|insert|need|want|give me|list|show|get|fetch)\b(.*\b(rows?|records?|tables?|columns?|datasets?|data)\b|( (me|about|around))* \d)/;

/** Headings before the part to act on. What comes earlier, such as older messages, is background. */
const HEADINGS = /^(Open request|User's own words|Request|User message)\b[^\n]*:$/gm;

/** The guardrail's yes or no and the memory's summary: the text in them is judged or shortened, not acted on. */
const ROUTINE = /^<request>$|^Conversation to summarize:/m;

/** Decides from the request text, without a model call. False unless a sentence clearly asks for complex reasoning. */
export function needsThinking(request: string): boolean {
  const heading = [...request.matchAll(HEADINGS)].at(-1);
  if (!heading && ROUTINE.test(request)) return false;
  const task = heading ? request.slice(heading.index + heading[0].length) : request;
  return task
    .toLowerCase()
    .split(/(?<=[.!?;])\s+|\n+/)
    .some((sentence) => {
      const complex = COMPLEX.map((pattern) => sentence.search(pattern)).filter((at) => at >= 0);
      if (!complex.length) return false;
      const simple = sentence.search(SIMPLE);
      return simple < 0 || Math.min(...complex) < simple; // the first thing asked for decides
    });
}

/** `format`: a JSON schema the reply must follow. */
export function createOllamaModel({ model, apiKey, baseUrl }: LlmConfig, think: boolean, format?: Record<string, unknown>): ChatOllama {
  // Ollama loads the model again whenever the context size changes, so apps that share it should use the same one.
  const numCtx = Number(process.env.LOCAL_LLM_CONTEXT) || undefined;
  return new ChatOllama({
    numCtx, model, think, format, baseUrl: rootUrl(baseUrl!), temperature: 0.2, maxRetries: 0, keepAlive: "30m", // loading the model again takes seconds
    ...(apiKey && { headers: { authorization: `Bearer ${apiKey}` } }),
  });
}

/** Models without a thinking mode refuse `think: true`. */
export const refusesThinking = (error: unknown) => /does not support thinking/i.test(String(error));
