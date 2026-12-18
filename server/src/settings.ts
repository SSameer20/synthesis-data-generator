import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as z from "zod";

// Git-ignored: it holds API keys in plain text (demo only).
const CONFIG_FILE = path.resolve(process.env.API_CONFIG ?? path.join(import.meta.dirname, "../api.config.json"));

const providerSchema = z.enum(["openai", "gemini", "local"]);
export type Provider = z.infer<typeof providerSchema>;
type CloudProvider = Exclude<Provider, "local">;

/** A server with an OpenAI-compatible API: Ollama, LM Studio, llama.cpp, vLLM. */
const localSchema = z.object({ baseUrl: z.string(), model: z.string() });

const configSchema = z.object({
  provider: providerSchema,
  keys: z.object({ openai: z.string().optional(), gemini: z.string().optional(), local: z.string().optional() }),
  local: localSchema.optional(),
});
type Config = z.infer<typeof configSchema>;

const MODELS: Record<CloudProvider, string> = {
  openai: process.env.OPENAI_MODEL || "gpt-6-luna",
  gemini: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
};

/** Used until an address is saved in the settings. The default is Ollama's. */
const LOCAL_DEFAULTS = { baseUrl: process.env.LOCAL_LLM_URL || "http://localhost:11434", model: process.env.LOCAL_LLM_MODEL || "" };

/** Keys from .env, used when none is saved in the settings. */
const serverKey = (provider: CloudProvider) => (provider === "openai" ? process.env.OPENAI_API_KEY : process.env.GEMINI_API_KEY) || undefined;

/** "http://localhost:11434", ".../v1/" and ".../api" all become "http://localhost:11434/v1". */
export function toApiUrl(baseUrl: string): string {
  const root = baseUrl.trim().replace(/\/+$/, "").replace(/\/(api|v1)$/, "");
  return `${root}/v1`;
}

function readConfig(): Config {
  if (!existsSync(CONFIG_FILE)) return { provider: "openai", keys: {} };
  return configSchema.parse(JSON.parse(readFileSync(CONFIG_FILE, "utf8")));
}

export interface LlmConfig {
  provider: Provider;
  model: string;
  apiKey?: string;
  /** Only for a local model. */
  baseUrl?: string;
}

/** Read for every LLM call, so a change applies without a restart. */
export function getLlmConfig(): LlmConfig {
  const { provider, keys, local = LOCAL_DEFAULTS } = readConfig();
  if (provider === "local") return { provider, model: local.model, apiKey: keys.local, baseUrl: toApiUrl(local.baseUrl) };
  return { provider, model: MODELS[provider], apiKey: keys[provider] ?? serverKey(provider) };
}

/** A model on the user's own machine writes a few words a second: every call and every word it is spared counts. */
export const isLocalModel = () => getLlmConfig().provider === "local";

/** Settings for the browser. Never includes a full key. */
export function getPublicSettings() {
  const { provider, keys, local = LOCAL_DEFAULTS } = readConfig();
  const savedKey = (p: Provider) => (keys[p] ? `••••${keys[p].slice(-4)}` : null);
  const describe = (p: CloudProvider) => ({ model: MODELS[p], savedKey: savedKey(p), hasServerKey: !!serverKey(p) });
  const active = getLlmConfig();
  return {
    provider,
    /** False when messages would fail: no key, or no local model chosen. */
    ready: provider === "local" ? !!active.model : !!active.apiKey,
    providers: {
      openai: describe("openai"),
      gemini: describe("gemini"),
      // Short local keys would be shown almost whole, so only say that there is one.
      local: { model: local.model, baseUrl: local.baseUrl, savedKey: keys.local ? "••••" : null, hasServerKey: false },
    },
  };
}

const keyInput = (min: number) => z.string().trim().regex(/^[\x21-\x7e]+$/).min(min).max(500);

/** The address may be on the local network; it is the user's own server. */
export const localServerInput = z.object({
  baseUrl: z.string().trim().max(300).pipe(z.url({ protocol: /^https?$/ })),
  apiKey: keyInput(1).nullable().optional(),
});

export const settingsInput = z.discriminatedUnion("provider", [
  z.object({
    provider: z.enum(["openai", "gemini"]),
    /** A new key, null to remove the saved one, or left out to keep it. */
    apiKey: keyInput(10).nullable().optional(),
  }),
  localServerInput.extend({ provider: z.literal("local"), model: z.string().trim().min(1).max(200) }),
]);

export function saveSettings(input: z.infer<typeof settingsInput>) {
  const { provider, apiKey } = input;
  const { keys, local } = readConfig();
  if (apiKey === null) delete keys[provider];
  else if (apiKey) keys[provider] = apiKey;
  const config: Config = { provider, keys, local: input.provider === "local" ? { baseUrl: input.baseUrl, model: input.model } : local };
  const temporary = `${CONFIG_FILE}.tmp`;
  writeFileSync(temporary, JSON.stringify(config, null, 2), { mode: 0o600 });
  renameSync(temporary, CONFIG_FILE);
}

/** The message is safe to show to the user. */
export class LocalServerError extends Error {}

/** Models installed on a local server. `apiKey` left out uses the saved one, if the address is the saved one. */
export async function listLocalModels({ baseUrl, apiKey }: z.infer<typeof localServerInput>): Promise<string[]> {
  const { keys, local } = readConfig();
  // A saved key only goes to the server it was saved for.
  const key = apiKey === undefined && local && toApiUrl(local.baseUrl) === toApiUrl(baseUrl) ? keys.local : apiKey;
  let res: Response;
  try {
    res = await fetch(`${toApiUrl(baseUrl)}/models`, { headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new LocalServerError(`No answer from ${baseUrl}. Start the model server (for Ollama: "ollama serve") and check the address.`);
  }
  if (res.status === 401 || res.status === 403) throw new LocalServerError("The model server refused the key.");
  const list = z.object({ data: z.array(z.object({ id: z.string() })).nullable() }).safeParse(await res.json().catch(() => null));
  if (!res.ok || !list.success) throw new LocalServerError("This server does not offer an OpenAI-compatible API (/v1/models).");
  return (list.data.data ?? []).map((m) => m.id);
}

/** Why a local model cannot be used, or undefined. Ollama adds ":latest" to names without a tag. */
export async function findLocalProblem(input: z.infer<typeof localServerInput> & { model: string }): Promise<string | undefined> {
  try {
    const models = await listLocalModels(input);
    if (models.includes(input.model) || models.includes(`${input.model}:latest`)) return undefined;
    return `The server has no model "${input.model}". ${models.length ? `It has: ${models.slice(0, 10).join(", ")}.` : `Install one first, for example "ollama pull ${input.model}".`}`;
  } catch (error) {
    if (error instanceof LocalServerError) return error.message;
    throw error;
  }
}

/** Asks the provider for its model list, which is free. Only a clear "no" counts as invalid. */
export async function isKeyRefused(provider: CloudProvider, apiKey: string): Promise<boolean> {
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
