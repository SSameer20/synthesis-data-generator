import type { AIMessage } from "@langchain/core/messages";
import type * as z from "zod";
import { createChatModel } from "../agent/model.js";

export interface LlmUsage {
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  reasoningTokens?: number;
}

/** Asks the model for a reply that matches `schema`. Tests replace this with a fake. */
export type AskLlm = <T extends Record<string, any>>(
  schema: z.ZodType<T>,
  system: string,
  user: string,
  onUsage?: (usage: LlmUsage) => void,
) => Promise<T>;

export const askModel: AskLlm = async (schema, system, user, onUsage) => {
  const { model, name } = createChatModel();
  const { raw, parsed } = await model
    .withStructuredOutput(schema, { name: "reply", method: "jsonSchema", strict: true, includeRaw: true })
    .invoke(
      [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      { signal: AbortSignal.timeout(600_000) },
    );
  const usage = (raw as AIMessage).usage_metadata;
  onUsage?.({
    model: name,
    inputTokens: usage?.input_tokens,
    outputTokens: usage?.output_tokens,
    cachedTokens: usage?.input_token_details?.cache_read,
    reasoningTokens: usage?.output_token_details?.reasoning,
  });
  return schema.parse(parsed);
};
