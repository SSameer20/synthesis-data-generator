import { ChatGoogle } from "@langchain/google";
import { ChatOpenAI } from "@langchain/openai";
import { getLlmConfig } from "../settings.js";

/** The chat model chosen in the settings. */
export function createChatModel(): { model: ChatOpenAI | ChatGoogle; name: string } {
  const { provider, model: name, apiKey } = getLlmConfig();
  if (!apiKey) throw new Error(`No ${provider === "openai" ? "OpenAI" : "Gemini"} API key. Add one in Settings.`);
  // LangChain waits and retries on rate limits.
  const model =
    provider === "openai"
      ? new ChatOpenAI({ model: name, apiKey, reasoning: { effort: "low" }, maxRetries: 5, timeout: 180_000 })
      : new ChatGoogle({ model: name, apiKey, maxRetries: 5 });
  return { model, name };
}
