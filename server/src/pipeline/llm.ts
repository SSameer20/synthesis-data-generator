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
  const reply = await model.withStructuredOutput(schema, { name: "reply", method: "jsonSchema", strict: true }).invoke([
    { role: "system", content: system },
    { role: "user", content: user },
  ]);
  return schema.parse(reply);
};
