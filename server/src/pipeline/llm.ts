import type { AIMessage, AIMessageChunk } from "@langchain/core/messages";
import type { ChatOpenAI } from "@langchain/openai";
import * as z from "zod";
import { createOllamaModel, isOllama, needsThinking, refusesThinking } from "../agent/ollama.js";
import { createChatModel, createLocalModel, LOCAL_TIMEOUT_MS } from "../agent/model.js";
import { getLlmConfig, type LlmConfig } from "../settings.js";

export interface LlmUsage {
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  reasoningTokens?: number;
  /** Only for Ollama: whether the model was asked to think. */
  think?: boolean;
}

/** Asks the model for a reply that matches `schema`. Tests replace this with a fake. */
export type AskLlm = <T extends Record<string, any>>(
  schema: z.ZodType<T>,
  system: string,
  user: string,
  onUsage?: (usage: LlmUsage) => void,
) => Promise<T>;

export const askModel: AskLlm = async (schema, system, user, onUsage) => {
  const config = getLlmConfig();
  if (config.provider === "local") return askLocal(config, schema, system, user, onUsage);
  const { model, name } = await createChatModel(user, config); // hosted from here on
  const { raw, parsed } = await (model as ChatOpenAI)
    .withStructuredOutput(schema, { name: "reply", method: "jsonSchema", strict: true, includeRaw: true })
    .invoke(
      [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      { signal: AbortSignal.timeout(600_000) },
    );
  onUsage?.(readUsage(name, raw as AIMessage));
  return schema.parse(parsed);
};

function readUsage(model: string, { usage_metadata: usage }: Pick<AIMessage, "usage_metadata">): LlmUsage {
  return {
    model,
    inputTokens: usage?.input_tokens,
    outputTokens: usage?.output_tokens,
    cachedTokens: usage?.input_token_details?.cache_read,
    reasoningTokens: usage?.output_token_details?.reasoning,
  };
}

type JsonSchema = { type?: string | string[]; properties?: Record<string, JsonSchema>; required?: string[]; items?: JsonSchema; anyOf?: JsonSchema[]; minItems?: number };

/** Zod writes a nullable text as type ["string", "null"] and other nullables as anyOf. */
const isNullable = (s: JsonSchema): boolean => [s.type].flat().includes("null") || !!s.anyOf?.some(isNullable);

/** The value a left out field stands for, or undefined when it has to be written. `nested`: inside a list. */
function emptyValue(name: string, s: JsonSchema, nested: boolean): unknown {
  if (!nested) return undefined; // the answer itself, such as "allowed" or "reply", is never guessed
  if (isNullable(s)) return null;
  if (s.type === "array" && s.items?.type === "string" && !s.minItems) return [];
  return s.type === "boolean" ? false : name === "description" ? "" : undefined;
}

/**
 * The same schema with fields that may be left out. A table design is mostly null and false; without them a
 * local model answers in a third of the time.
 */
export function shortSchema(s: JsonSchema, nested = false): JsonSchema {
  if (s.anyOf) return { ...s, anyOf: s.anyOf.map((o) => shortSchema(o, nested)) };
  if (s.items) return { ...s, items: shortSchema(s.items, true) };
  if (!s.properties) return s;
  const fields = Object.entries(s.properties);
  const required = fields.filter(([name, f]) => fields.length === 1 || emptyValue(name, f, nested) === undefined).map(([name]) => name);
  return { ...s, properties: Object.fromEntries(fields.map(([name, f]) => [name, shortSchema(f, nested)])), required };
}

/** Puts the left out fields back. */
export function fillReply(value: unknown, s: JsonSchema, nested = false): unknown {
  if (value === null || typeof value !== "object") return value;
  if (s.anyOf) return fillReply(value, s.anyOf.find((o) => o.type !== "null") ?? {}, nested);
  if (Array.isArray(value)) return s.items ? value.map((v) => fillReply(v, s.items!, true)) : value;
  if (!s.properties) return value;
  const filled: Record<string, unknown> = { ...value };
  for (const [name, f] of Object.entries(s.properties)) filled[name] = name in value ? fillReply(filled[name], f, nested) : emptyValue(name, f, nested);
  return filled;
}

const LOCAL_ATTEMPTS = 3;

/** The JSON object in a reply that may have thoughts, a code fence or a sentence around it. */
export function extractJson(text: string): unknown {
  const clean = text.replace(/<think>[\s\S]*?<\/think>/g, "");
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("The reply has no JSON object.");
  return JSON.parse(clean.slice(start, end + 1));
}

/**
 * Local models are less exact than hosted ones, and their servers differ: the schema is part of the prompt (Ollama
 * enforces its shape but does not show it to the model), the reply is checked here, and mistakes are sent back.
 */
const askLocal = async <T extends Record<string, any>>(config: LlmConfig, schema: z.ZodType<T>, system: string, user: string, onUsage?: (usage: LlmUsage) => void): Promise<T> => {
  const fullSchema = z.toJSONSchema(schema) as JsonSchema;
  const jsonSchema = shortSchema(fullSchema) as Record<string, unknown>;
  const instructions = `${system}\n\nReply with one JSON object on one line and nothing else. Leave out optional fields that would be null, false or empty. It must match this JSON schema:\n${JSON.stringify(jsonSchema)}`;
  const total: LlmUsage = { model: config.model, inputTokens: 0, outputTokens: 0 };
  if (!config.model) throw new Error("No local model chosen. Pick one in Settings.");
  const ollama = await isOllama(config.baseUrl!);
  let think = ollama && needsThinking(user);
  let enforce = true;
  let feedback = "";
  let problem = "";
  for (let attempt = 1; attempt <= LOCAL_ATTEMPTS; attempt++) {
    let reply: AIMessageChunk;
    try {
      // Streamed: slow models would hit the HTTP client's 5 minute limit for a first byte, and LangChain parses
      // whole replies itself, which fails on thoughts and code fences.
      const extra = enforce ? { response_format: { type: "json_schema", json_schema: { name: "reply", schema: jsonSchema, strict: true } } } : undefined;
      const model = ollama ? createOllamaModel(config, think, enforce ? jsonSchema : undefined) : createLocalModel(config, extra);
      const stream = await model.stream(
        [{ role: "system", content: instructions }, { role: "user", content: user + feedback }],
        { signal: AbortSignal.timeout(LOCAL_TIMEOUT_MS) },
      );
      let whole: AIMessageChunk | undefined;
      for await (const chunk of stream) whole = whole ? whole.concat(chunk as AIMessageChunk) : (chunk as AIMessageChunk);
      if (!whole) throw new Error("empty reply");
      reply = whole;
    } catch (error) {
      const { status = (error as { status_code?: number }).status_code } = error as { status?: number };
      if (think && refusesThinking(error)) {
        think = false;
        attempt--; // nothing was asked yet
        continue;
      }
      if (enforce && (status === 400 || status === 422 || status === 501)) {
        enforce = false; // this server does not know response_format: the prompt alone has to do
        problem = String(error);
        continue;
      }
      if (status === undefined) throw new Error(`The local model at ${config.baseUrl} did not answer. Is its server running? (${error instanceof Error ? error.message : String(error)})`);
      throw error;
    }
    const usage = readUsage(config.model, reply);
    total.inputTokens! += usage.inputTokens ?? 0;
    total.outputTokens! += usage.outputTokens ?? 0;
    onUsage?.({ ...total, ...(ollama && { think }) });
    try {
      return schema.parse(fillReply(extractJson(reply.text), fullSchema));
    } catch (error) {
      problem = error instanceof z.ZodError ? z.prettifyError(error) : String(error);
      feedback = `\n\nYour previous reply was not valid:\n${problem.slice(0, 1000)}\nReply again with the corrected JSON object only.`;
    }
  }
  throw new Error(`The local model ${config.model} did not give a usable reply after ${LOCAL_ATTEMPTS} tries. A larger model or context length may help. ${problem.slice(0, 300)}`);
};
