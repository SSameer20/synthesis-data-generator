import { createHash, randomBytes } from "node:crypto";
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

/**
 * A remote MCP server. Sign-in follows the MCP authorization spec: the server names its
 * authorization server, and the app registers itself there when that is allowed (dynamic client
 * registration). Servers that do not allow it, such as Google's, need an OAuth client from .env.
 */
interface McpIntegration {
  name: string;
  description: string;
  /** Key under mcpServers in user.json. */
  server: string;
  url: string;
  scopes: string[];
  /** A pre-registered OAuth client, needed when the authorization server has no registration endpoint. */
  clientId?: string;
  clientSecret?: string;
  /** .env names of that client, shown when it is needed and missing. */
  envNames: string;
  /** Sent with the sign-in, such as Google's offline access for a refresh token. */
  extraAuthParams?: Record<string, string>;
  /** The RFC 8707 resource parameter MCP servers expect. Google does not take it. */
  sendResource: boolean;
  /** The signed-in account, shown in the settings. */
  account?: (token: string) => Promise<string | undefined>;
}

const INTEGRATIONS: Record<IntegrationId, McpIntegration> = {
  gmail: {
    name: "Gmail",
    description: "Read and send email from chats.",
    server: "gmail",
    // "mcp/v1self" offers the tools that need no approval form, which this app cannot show yet.
    url: process.env.GMAIL_MCP_URL || "https://gmailmcp.googleapis.com/mcp/v1self",
    scopes: ["openid", "email", "https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose", "https://www.googleapis.com/auth/gmail.modify"],
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    envNames: "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET",
    extraAuthParams: { access_type: "offline", prompt: "consent" },
    sendResource: false,
    account: async (token) => {
      const res = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${token}` } });
      return res.ok ? ((await res.json()) as { email?: string }).email : undefined;
    },
  },
  jira: {
    name: "Jira",
    description: "Look up and create Jira issues from chats.",
    server: "atlassian",
    url: process.env.ATLASSIAN_MCP_URL || "https://mcp.atlassian.com/v2/mcp",
    scopes: ["read:me", "offline_access", "read:jira:agent-interface", "write:jira:agent-interface", "search:jira:agent-interface"],
    clientId: process.env.ATLASSIAN_CLIENT_ID,
    clientSecret: process.env.ATLASSIAN_CLIENT_SECRET,
    envNames: "ATLASSIAN_CLIENT_ID and ATLASSIAN_CLIENT_SECRET",
    sendResource: true,
  },
};

const serverSchema = z.object({ transport: z.literal("http").default("http"), url: z.string(), headers: z.record(z.string(), z.string()).optional() });
const metaSchema = z.object({
  enabled: z.boolean(),
  accessToken: z.string().optional(),
  refreshToken: z.string().optional(),
  /** ms since epoch. */
  expiresAt: z.number().optional(),
  account: z.string().optional(),
  scopes: z.array(z.string()).optional(),
  connectedAt: z.string().optional(),
});
type Meta = z.infer<typeof metaSchema>;
/** A client the app registered itself, kept so the next sign-in reuses it. */
const clientSchema = z.object({ issuer: z.string(), redirectUri: z.string(), clientId: z.string(), clientSecret: z.string().optional() });
const fileSchema = z.object({
  /** In the shape MCP clients read: only integrations that are on and signed in. */
  mcpServers: z.record(z.string(), serverSchema).default({}),
  integrations: z.record(z.string(), metaSchema).default({}),
  clients: z.record(z.string(), clientSchema).default({}),
});
type UserFile = z.infer<typeof fileSchema>;
export type McpServers = UserFile["mcpServers"];

function read(): UserFile {
  if (!existsSync(FILE)) return { mcpServers: {}, integrations: {}, clients: {} };
  return fileSchema.parse(JSON.parse(readFileSync(FILE, "utf8")));
}

function write(data: UserFile) {
  // mcpServers always follows the metadata, so the two cannot drift apart.
  data.mcpServers = {};
  for (const id of integrationIds) {
    const meta = data.integrations[id];
    const { server, url } = INTEGRATIONS[id];
    if (meta?.enabled && meta.accessToken) data.mcpServers[server] = { transport: "http", url, headers: { Authorization: `Bearer ${meta.accessToken}` } };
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

export class IntegrationError extends Error {}

// ---- Discovery (MCP authorization spec: RFC 9728, then RFC 8414 or OpenID) ----

interface AuthServer {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
}

const discovered = new Map<IntegrationId, AuthServer>();

async function getJson<T>(url: string): Promise<T | undefined> {
  const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
  if (!res?.ok) return undefined;
  return (await res.json().catch(() => undefined)) as T | undefined;
}

/** "https://a.com/x" → the well-known URLs to try, path-aware first. */
function wellKnown(base: string, name: string): string[] {
  const { origin, pathname } = new URL(base);
  const rest = pathname.replace(/\/+$/, "");
  return [...(rest ? [`${origin}/.well-known/${name}${rest}`, `${origin}${rest}/.well-known/${name}`] : []), `${origin}/.well-known/${name}`];
}

async function discover(id: IntegrationId): Promise<AuthServer> {
  const cached = discovered.get(id);
  if (cached) return cached;
  const { url, name } = INTEGRATIONS[id];
  let resource: { authorization_servers?: string[] } | undefined;
  for (const candidate of wellKnown(url, "oauth-protected-resource")) if ((resource = await getJson(candidate))?.authorization_servers?.length) break;
  // Without resource metadata, the MCP server's own origin is its authorization server.
  const issuers = resource?.authorization_servers?.length ? resource.authorization_servers : [new URL(url).origin];
  for (const issuer of issuers) {
    for (const candidate of [...wellKnown(issuer, "oauth-authorization-server"), ...wellKnown(issuer, "openid-configuration")]) {
      const meta = await getJson<AuthServer>(candidate);
      if (meta?.authorization_endpoint && meta.token_endpoint) {
        const found = { ...meta, issuer: meta.issuer ?? issuer };
        discovered.set(id, found);
        return found;
      }
    }
  }
  throw new IntegrationError(`Could not find how to sign in to ${name}. Is ${url} reachable?`);
}

const callbackUrl = (id: IntegrationId) => `${PUBLIC_URL}/api/integrations/${id}/callback`;

/** The .env client when set; otherwise one the app registers itself (RFC 7591) and keeps. */
async function getClient(id: IntegrationId, server: AuthServer): Promise<{ clientId: string; clientSecret?: string }> {
  const integration = INTEGRATIONS[id];
  if (integration.clientId) return { clientId: integration.clientId, clientSecret: integration.clientSecret };
  const redirectUri = callbackUrl(id);
  const saved = read().clients[id];
  if (saved && saved.issuer === server.issuer && saved.redirectUri === redirectUri) return saved;
  if (!server.registration_endpoint) throw new IntegrationError(`${integration.name} sign-in is not set up yet. Add ${integration.envNames} to server/.env and restart the server.`);
  const res = await fetch(server.registration_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_name: "Synthesis",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: integration.scopes.join(" "),
    }),
  });
  if (!res.ok) throw new IntegrationError(`${integration.name} refused to register this app (${res.status}).`);
  const client = (await res.json()) as { client_id: string; client_secret?: string };
  const data = read();
  data.clients[id] = { issuer: server.issuer, redirectUri, clientId: client.client_id, clientSecret: client.client_secret };
  write(data);
  return { clientId: client.client_id, clientSecret: client.client_secret };
}

// ---- Settings ----

export interface PublicIntegration {
  id: IntegrationId;
  name: string;
  description: string;
  enabled: boolean;
  connected: boolean;
  account?: string;
  connectedAt?: string;
  /** The MCP server it connects to. */
  url: string;
  /** False only when it needs an OAuth client in .env that is missing. */
  oauth: boolean;
  envNames: string;
}

/** Whether "Authenticate" can work: a .env client, or a server that lets the app register. Checked once per server start. */
const canSignIn = new Map<IntegrationId, boolean>();

export async function listIntegrations(): Promise<PublicIntegration[]> {
  const { integrations } = read();
  return Promise.all(
    integrationIds.map(async (id) => {
      const p = INTEGRATIONS[id];
      const meta = integrations[id];
      if (!canSignIn.has(id)) canSignIn.set(id, !!p.clientId || !!(await discover(id).catch(() => undefined))?.registration_endpoint);
      return {
        id, name: p.name, description: p.description, url: p.url,
        enabled: !!meta?.enabled, connected: !!meta?.accessToken,
        account: meta?.account, connectedAt: meta?.connectedAt,
        oauth: canSignIn.get(id)!, envNames: p.envNames,
      };
    }),
  );
}

export function setEnabled(id: IntegrationId, enabled: boolean) {
  // Turning on needs a sign-in first: that goes through authorizeUrl and finishAuthorization.
  if (enabled && !read().integrations[id]?.accessToken) throw new IntegrationError(`Sign in to ${INTEGRATIONS[id].name} first.`);
  update(id, (meta) => ({ ...meta, enabled }));
}

export function disconnect(id: IntegrationId) {
  update(id, () => ({ enabled: false }));
}

// ---- OAuth with PKCE ----

const STATE_TTL = 10 * 60_000;
const states = new Map<string, { id: IntegrationId; at: number; verifier: string }>();

export async function authorizeUrl(id: IntegrationId): Promise<string> {
  const p = INTEGRATIONS[id];
  const server = await discover(id);
  const { clientId } = await getClient(id, server);
  for (const [key, s] of states) if (Date.now() - s.at > STATE_TTL) states.delete(key);
  const state = randomBytes(16).toString("hex");
  const verifier = randomBytes(32).toString("base64url");
  states.set(state, { id, at: Date.now(), verifier });
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: callbackUrl(id),
    response_type: "code",
    scope: p.scopes.join(" "),
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    ...(p.sendResource && { resource: p.url }),
    ...p.extraAuthParams,
  });
  return `${server.authorization_endpoint}?${params}`;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
}

async function requestToken(id: IntegrationId, body: Record<string, string>): Promise<TokenResponse> {
  const p = INTEGRATIONS[id];
  const server = await discover(id);
  const { clientId, clientSecret } = await getClient(id, server);
  const res = await fetch(server.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: clientId, ...(clientSecret && { client_secret: clientSecret }), ...(p.sendResource && { resource: p.url }), ...body }),
  });
  if (!res.ok) throw new IntegrationError(`${p.name} refused the sign-in (${res.status}).`);
  return (await res.json()) as TokenResponse;
}

const expiry = (token: TokenResponse) => (token.expires_in ? Date.now() + token.expires_in * 1000 : undefined);

/** The authorization server sends the user back here with a one-time code, exchanged for tokens. */
export async function finishAuthorization(id: IntegrationId, code: string, state: string) {
  const saved = states.get(state);
  states.delete(state);
  if (!saved || saved.id !== id || Date.now() - saved.at > STATE_TTL) throw new IntegrationError("This sign-in link has expired. Try again.");
  const p = INTEGRATIONS[id];
  const token = await requestToken(id, { grant_type: "authorization_code", code, redirect_uri: callbackUrl(id), code_verifier: saved.verifier });
  const account = await p.account?.(token.access_token).catch(() => undefined);
  update(id, () => ({
    enabled: true,
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt: expiry(token),
    scopes: token.scope?.split(/[ ,]+/) ?? p.scopes,
    account,
    connectedAt: new Date().toISOString(),
  }));
}

/** Renews a token that expires within a minute. Left as is when that fails: the MCP call then reports it. */
async function refreshIfDue(id: IntegrationId) {
  const meta = read().integrations[id];
  if (!meta?.enabled || !meta.refreshToken || !meta.expiresAt || meta.expiresAt - Date.now() > 60_000) return;
  try {
    const token = await requestToken(id, { grant_type: "refresh_token", refresh_token: meta.refreshToken });
    update(id, (m) => ({ ...m, accessToken: token.access_token, refreshToken: token.refresh_token ?? m.refreshToken, expiresAt: expiry(token) }));
  } catch {
    // The settings offer to sign in again.
  }
}

/** Names of the integrations that are on and signed in. */
export function activeIntegrationNames(): string[] {
  const { integrations } = read();
  return integrationIds.filter((id) => integrations[id]?.enabled && integrations[id]?.accessToken).map((id) => INTEGRATIONS[id].name);
}

/** The MCP servers of the integrations that are on, with fresh tokens, ready for an MCP client. */
export async function getMcpServers(): Promise<McpServers> {
  for (const id of integrationIds) await refreshIfDue(id);
  return read().mcpServers;
}
