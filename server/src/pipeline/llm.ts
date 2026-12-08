import { setTimeout as sleep } from "node:timers/promises";
import { ChatGoogle } from "@langchain/google";
import type * as z from "zod";

/** Asks the model for a reply that matches `schema`. Tests replace this with a fake. */
export type AskLlm = <T extends Record<string, any>>(schema: z.ZodType<T>, system: string, user: string) => Promise<T>;

// The Gemini free tier allows 15 requests per minute; raise GEMINI_RPM on a paid plan.
const REQUEST_GAP_MS = 60_000 / (Number(process.env.GEMINI_RPM) || 15);
const RATE_LIMIT_RETRIES = 10;

let model: ChatGoogle | undefined;
let nextSlot = 0;

/** Spaces out requests across all runs. */
async function waitForSlot() {
  const slot = Math.max(Date.now(), nextSlot);
  nextSlot = slot + REQUEST_GAP_MS;
  await sleep(slot - Date.now());
}

/** Milliseconds to wait after a per-minute rate limit, or null if waiting will not help. */
function rateLimitDelay(error: any): number | null {
  if (error?.statusCode !== 429) return null;
  const details = JSON.stringify(error.data ?? "");
  if (details.includes("PerDay")) return null;
  return (Number(/"retryDelay":"([\d.]+)s"/.exec(details)?.[1] ?? 30) + 1) * 1000;
}

export const askGemini: AskLlm = async (schema, system, user) => {
  // Created on first use so the server still starts without GOOGLE_API_KEY.
  model ??= new ChatGoogle({ model: "gemini-3.1-flash-lite", temperature: 1 });
  const structured = model.withStructuredOutput(schema);
  const messages = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];

  for (let retry = 0; ; retry++) {
    await waitForSlot();
    try {
      return schema.parse(await structured.invoke(messages, { signal: AbortSignal.timeout(180_000) }));
    } catch (error) {
      const delay = rateLimitDelay(error);
      if (delay === null || retry === RATE_LIMIT_RETRIES) throw error;
      nextSlot = Math.max(nextSlot, Date.now() + delay);
    }
  }
};
