import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as z from "zod";

// Git-ignored: it holds API keys in plain text (demo only).
const CONFIG_FILE = path.resolve(process.env.API_CONFIG ?? path.join(import.meta.dirname, "../api.config.json"));

const providerSchema = z.enum(["openai", "gemini"]);
export type Provider = z.infer<typeof providerSchema>;

const configSchema = z.object({
  provider: providerSchema,
  keys: z.object({ openai: z.string().optional(), gemini: z.string().optional() }),
});
type Config = z.infer<typeof configSchema>;

const MODELS: Record<Provider, string> = {
  openai: process.env.OPENAI_MODEL || "gpt-6-luna",
  gemini: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
};

/** Keys from .env, used when none is saved in the settings. */
const serverKey = (provider: Provider) => (provider === "openai" ? process.env.OPENAI_API_KEY : process.env.GEMINI_API_KEY) || undefined;

function readConfig(): Config {
  if (!existsSync(CONFIG_FILE)) return { provider: "openai", keys: {} };
  return configSchema.parse(JSON.parse(readFileSync(CONFIG_FILE, "utf8")));
}

/** Read for every LLM call, so a change applies without a restart. */
export function getLlmConfig(): { provider: Provider; model: string; apiKey?: string } {
  const { provider, keys } = readConfig();
  return { provider, model: MODELS[provider], apiKey: keys[provider] ?? serverKey(provider) };
}

/** Settings for the browser. Never includes a full key. */
export function getPublicSettings() {
  const { provider, keys } = readConfig();
  const describe = (p: Provider) => ({ model: MODELS[p], savedKey: keys[p] ? `••••${keys[p].slice(-4)}` : null, hasServerKey: !!serverKey(p) });
  return { provider, providers: { openai: describe("openai"), gemini: describe("gemini") } };
}

export const settingsInput = z.object({
  provider: providerSchema,
  /** A new key, null to remove the saved one, or left out to keep it. */
  apiKey: z.string().trim().regex(/^[\x21-\x7e]{10,500}$/).nullable().optional(),
});

export function saveSettings({ provider, apiKey }: z.infer<typeof settingsInput>) {
  const { keys } = readConfig();
  if (apiKey === null) delete keys[provider];
  else if (apiKey) keys[provider] = apiKey;
  const temporary = `${CONFIG_FILE}.tmp`;
  writeFileSync(temporary, JSON.stringify({ provider, keys }, null, 2), { mode: 0o600 });
  renameSync(temporary, CONFIG_FILE);
}

/** Asks the provider for its model list, which is free. Only a clear "no" counts as invalid. */
export async function isKeyRefused(provider: Provider, apiKey: string): Promise<boolean> {
  const [url, headers]: [string, Record<string, string>] =
    provider === "openai"
      ? ["https://api.openai.com/v1/models", { authorization: `Bearer ${apiKey}` }]
      : ["https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", { "x-goog-api-key": apiKey }];
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
    return res.status === 401 || (provider === "gemini" && res.status === 400);
  } catch {
    return false; // offline: save it and let the first request tell
  }
}
