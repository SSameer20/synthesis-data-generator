import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as z from "zod";

// Git-ignored: it holds access tokens in plain text (internal server only), like api.config.json.
const FILE = path.resolve(process.env.USER_CONFIG ?? path.join(import.meta.dirname, "../user.json"));

/** Where the browser reaches the server: the client proxies /api/*, so OAuth callbacks go through it. */
const PUBLIC_URL = (process.env.PUBLIC_URL || "http://localhost:3000").replace(/\/+$/, "");

export const integrationIds = ["gmail", "jira"] as const;
export type IntegrationId = (typeof integrationIds)[number];
export const isIntegrationId = (id: string): id is IntegrationId => (integrationIds as readonly string[]).includes(id);

interface Provider {
  name: string;
  description: string;
  /** Key under mcpServers. */
  server: string;
  mcpUrl: string;
  authUrl: string;
  tokenUrl: string;
  scopes: string[];
  clientId?: string;
  clientSecret?: string;
  extraAuthParams: Record<string, string>;
  /** The signed-in account, shown in the settings. */
  account: (token: string) => Promise<string | undefined>;
  /** What to paste when OAuth is not set up. */
  tokenHint: string;
}

const PROVIDERS: Record<IntegrationId, Provider> = {
  gmail: {
    name: "Gmail",
    description: "Read and send email from chats.",
    server: "gmail-mcp",
    mcpUrl: process.env.GMAIL_MCP_URL || "https://gmailmcp.googleapis.com/mcp/v1",
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scopes: ["openid", "email", "https://www.googleapis.com/auth/gmail.modify"],
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    extraAuthParams: { access_type: "offline", prompt: "consent" },
    account: async (token) => {
      const res = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${token}` } });
      return res.ok ? ((await res.json()) as { email?: string }).email : undefined;
    },
    tokenHint: "A Google OAuth access token",
  },
  jira: {
    name: "Jira",
    description: "Look up and create Jira issues from chats.",
    server: "atlassian-mcp",
    mcpUrl: process.env.ATLASSIAN_MCP_URL || "https://mcp.atlassian.com/v2/mcp",
    authUrl: "https://auth.atlassian.com/authorize",
    tokenUrl: "https://auth.atlassian.com/oauth/token",
    scopes: ["read:jira-work", "write:jira-work", "read:jira-user", "read:me", "offline_access"],
    clientId: process.env.ATLASSIAN_CLIENT_ID,
    clientSecret: process.env.ATLASSIAN_CLIENT_SECRET,
    extraAuthParams: { audience: "api.atlassian.com", prompt: "consent" },
    account: async (token) => {
      const res = await fetch("https://api.atlassian.com/me", { headers: { Authorization: `Bearer ${token}` } });
      return res.ok ? ((await res.json()) as { email?: string }).email : undefined;
    },
    tokenHint: "An Atlassian API key",
  },
};

const serverSchema = z.object({ url: z.string(), headers: z.record(z.string(), z.string()).optional() });
const metaSchema = z.object({
  enabled: z.boolean(),
  accessToken: z.string().optional(),
  refreshToken: z.string().optional(),
  /** ms since epoch. */
  expiresAt: z.number().optional(),
  account: z.string().optional(),
  scopes: z.array(z.string()).optional(),
  method: z.enum(["oauth", "token"]).optional(),
  connectedAt: z.string().optional(),
});
type Meta = z.infer<typeof metaSchema>;
const fileSchema = z.object({
  /** In the shape MCP clients read: only integrations that are on and signed in. */
  mcpServers: z.record(z.string(), serverSchema).default({}),
  integrations: z.record(z.string(), metaSchema).default({}),
});
type UserFile = z.infer<typeof fileSchema>;

function read(): UserFile {
  if (!existsSync(FILE)) return { mcpServers: {}, integrations: {} };
  return fileSchema.parse(JSON.parse(readFileSync(FILE, "utf8")));
}

function write(data: UserFile) {
  // mcpServers always follows the metadata, so the two cannot drift apart.
  for (const id of integrationIds) {
    const meta = data.integrations[id];
    const { server, mcpUrl } = PROVIDERS[id];
    if (meta?.enabled && meta.accessToken) data.mcpServers[server] = { url: mcpUrl, headers: { Authorization: `Bearer ${meta.accessToken}` } };
    else delete data.mcpServers[server];
  }
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  renameSync(tmp, FILE);
}

function update(id: IntegrationId, change: (meta: Meta) => Meta) {
  const data = read();
  data.integrations[id] = change(data.integrations[id] ?? { enabled: false });
  write(data);
}

export interface PublicIntegration {
  id: IntegrationId;
  name: string;
  description: string;
  enabled: boolean;
  connected: boolean;
  account?: string;
  connectedAt?: string;
  /** OAuth client id and secret are in .env, so "Authenticate" can open the sign-in page. */
  oauth: boolean;
  tokenHint: string;
}

export function listIntegrations(): PublicIntegration[] {
  const { integrations } = read();
  return integrationIds.map((id) => {
    const p = PROVIDERS[id];
    const meta = integrations[id];
    return {
      id, name: p.name, description: p.description,
      enabled: !!meta?.enabled, connected: !!meta?.accessToken,
      account: meta?.account, connectedAt: meta?.connectedAt,
      oauth: !!(p.clientId && p.clientSecret), tokenHint: p.tokenHint,
    };
  });
}

export function setEnabled(id: IntegrationId, enabled: boolean) {
  update(id, (meta) => ({ ...meta, enabled }));
}

export function disconnect(id: IntegrationId) {
  update(id, () => ({ enabled: false }));
}

/** A token pasted by hand, for when no OAuth app is set up. Checked against the provider first where it can be. */
export async function saveToken(id: IntegrationId, token: string) {
  const account = await PROVIDERS[id].account(token).catch(() => undefined);
  update(id, () => ({ enabled: true, accessToken: token, account, method: "token", connectedAt: new Date().toISOString() }));
}

// ---- OAuth ----

const STATE_TTL = 10 * 60_000;
const states = new Map<string, { id: IntegrationId; at: number }>();
const callbackUrl = (id: IntegrationId) => `${PUBLIC_URL}/api/integrations/${id}/callback`;

export class IntegrationError extends Error {}

export function authorizeUrl(id: IntegrationId): string {
  const p = PROVIDERS[id];
  if (!p.clientId || !p.clientSecret) throw new IntegrationError(`${p.name} sign-in is not set up on the server.`);
  for (const [key, s] of states) if (Date.now() - s.at > STATE_TTL) states.delete(key);
  const state = randomBytes(16).toString("hex");
  states.set(state, { id, at: Date.now() });
  const params = new URLSearchParams({
    client_id: p.clientId, redirect_uri: callbackUrl(id), response_type: "code", scope: p.scopes.join(" "), state, ...p.extraAuthParams,
  });
  return `${p.authUrl}?${params}`;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
}

async function requestToken(p: Provider, body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(p.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: p.clientId!, client_secret: p.clientSecret!, ...body }),
  });
  if (!res.ok) throw new IntegrationError(`${p.name} refused the sign-in (${res.status}).`);
  return (await res.json()) as TokenResponse;
}

/** The provider sends the user back here with a one-time code, exchanged for tokens. */
export async function finishAuthorization(id: IntegrationId, code: string, state: string) {
  const saved = states.get(state);
  states.delete(state);
  if (!saved || saved.id !== id || Date.now() - saved.at > STATE_TTL) throw new IntegrationError("This sign-in link has expired. Try again.");
  const p = PROVIDERS[id];
  const token = await requestToken(p, { grant_type: "authorization_code", code, redirect_uri: callbackUrl(id) });
  const account = await p.account(token.access_token).catch(() => undefined);
  update(id, () => ({
    enabled: true,
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt: token.expires_in ? Date.now() + token.expires_in * 1000 : undefined,
    scopes: token.scope?.split(/[ ,]+/) ?? p.scopes,
    account,
    method: "oauth",
    connectedAt: new Date().toISOString(),
  }));
}

/**
 * The MCP servers of the integrations that are on, with fresh tokens: OAuth tokens that expire
 * within a minute are renewed first. This is what the agent hands to its MCP client.
 */
export async function getMcpServers(): Promise<UserFile["mcpServers"]> {
  const data = read();
  for (const id of integrationIds) {
    const meta = data.integrations[id];
    const p = PROVIDERS[id];
    if (!meta?.enabled || !meta.refreshToken || !meta.expiresAt || meta.expiresAt - Date.now() > 60_000 || !p.clientId) continue;
    try {
      const token = await requestToken(p, { grant_type: "refresh_token", refresh_token: meta.refreshToken });
      update(id, (m) => ({ ...m, accessToken: token.access_token, refreshToken: token.refresh_token ?? m.refreshToken, expiresAt: token.expires_in ? Date.now() + token.expires_in * 1000 : undefined }));
    } catch {
      // Left as is: the MCP call reports the expired token, and the settings offer to sign in again.
    }
  }
  return read().mcpServers;
}
