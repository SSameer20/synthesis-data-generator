import type { AIMessage } from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";
import type * as z from "zod";
import { OPENAI_MODEL } from "../agent/openai.js";

/** Asks the model for a reply that matches `schema`. Tests replace this with a fake. */
export type AskLlm = <T extends Record<string, any>>(schema: z.ZodType<T>, system: string, user: string) => Promise<T>;

let model: ChatOpenAI | undefined;

export const askOpenAi: AskLlm = async (schema, system, user) => {
  // Created on first use so the server still starts without OPENAI_API_KEY.
  // LangChain waits and retries on rate limits, and fails at once when credit runs out.
  model ??= new ChatOpenAI({ model: OPENAI_MODEL, reasoning: { effort: "low" }, maxRetries: 5, timeout: 180_000 });
  const { raw, parsed } = await model
    .withStructuredOutput(schema, { name: "reply", method: "jsonSchema", strict: true, includeRaw: true })
    .invoke([
      { role: "system", content: system },
      { role: "user", content: user },
    ]);
  const usage = (raw as AIMessage).usage_metadata;
  console.log(`LLM tokens: ${usage?.input_tokens} in, ${usage?.output_tokens} out`);
  return schema.parse(parsed);
};
