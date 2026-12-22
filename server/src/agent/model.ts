import { ChatGoogle } from "@langchain/google";
import type { ChatOllama } from "@langchain/ollama";
import { ChatOpenAI } from "@langchain/openai";
import { getLlmConfig, type LlmConfig } from "../settings.js";
import { createOllamaModel, isOllama, needsThinking } from "./ollama.js";

/** Local models can take minutes, and requests wait in line on one GPU. */
export const LOCAL_TIMEOUT_MS = 900_000;

/** `extra` is added to the request as is. */
export function createLocalModel({ model, apiKey, baseUrl }: LlmConfig, extra?: Record<string, unknown>): ChatOpenAI {
  if (!model) throw new Error("No local model chosen. Pick one in Settings.");
  // The client insists on a key; local servers ignore it. Chat completions, as few local servers have the newer API.
  return new ChatOpenAI({ model, apiKey: apiKey ?? "local", configuration: { baseURL: baseUrl }, useResponsesApi: false, temperature: 0.2, maxRetries: 1, timeout: LOCAL_TIMEOUT_MS, modelKwargs: extra });
}

/**
 * The chat model chosen in the settings, set up for `request`. `withTools`: for an agent that calls
 * tools; OpenAI then uses the Responses API, as Chat Completions refuses tools with reasoning on some models.
 */
export async function createChatModel(request: string, config = getLlmConfig(), withTools = false): Promise<{ model: ChatOpenAI | ChatGoogle | ChatOllama; name: string }> {
  const { provider, model: name, apiKey } = config;
  if (provider === "local" && name && (await isOllama(config.baseUrl!))) return { model: createOllamaModel(config, needsThinking(request)), name };
  if (provider === "local") return { model: createLocalModel(config), name };
  if (!apiKey) throw new Error(`No ${provider === "openai" ? "OpenAI" : "Gemini"} API key. Add one in Settings.`);
  // LangChain waits and retries on rate limits.
  const model =
    provider === "openai"
      ? new ChatOpenAI({ model: name, apiKey, reasoning: { effort: "low" }, maxRetries: 5, timeout: 180_000, ...(withTools && { useResponsesApi: true }) })
      : new ChatGoogle({ model: name, apiKey, maxRetries: 5 });
  return { model, name };
}
