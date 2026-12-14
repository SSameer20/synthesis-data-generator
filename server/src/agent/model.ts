import { ChatGoogle } from "@langchain/google";
import { ChatOpenAI } from "@langchain/openai";
import { getLlmConfig, type LlmConfig } from "../settings.js";

/** Local models can take minutes, and requests wait in line on one GPU. */
export const LOCAL_TIMEOUT_MS = 900_000;

/** `extra` is added to the request as is. */
export function createLocalModel({ model, apiKey, baseUrl }: LlmConfig, extra?: Record<string, unknown>): ChatOpenAI {
  if (!model) throw new Error("No local model chosen. Pick one in Settings.");
  // The client insists on a key; local servers ignore it. Chat completions, as few local servers have the newer API.
  return new ChatOpenAI({ model, apiKey: apiKey ?? "local", configuration: { baseURL: baseUrl }, useResponsesApi: false, temperature: 0.2, maxRetries: 1, timeout: LOCAL_TIMEOUT_MS, modelKwargs: extra });
}

/** The chat model chosen in the settings. */
export function createChatModel(config = getLlmConfig()): { model: ChatOpenAI | ChatGoogle; name: string } {
  const { provider, model: name, apiKey } = config;
  if (provider === "local") return { model: createLocalModel(config), name };
  if (!apiKey) throw new Error(`No ${provider === "openai" ? "OpenAI" : "Gemini"} API key. Add one in Settings.`);
  // LangChain waits and retries on rate limits.
  const model =
    provider === "openai"
      ? new ChatOpenAI({ model: name, apiKey, reasoning: { effort: "low" }, maxRetries: 5, timeout: 180_000 })
      : new ChatGoogle({ model: name, apiKey, maxRetries: 5 });
  return { model, name };
}
