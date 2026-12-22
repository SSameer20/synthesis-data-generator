export interface FileNode {
  name: string;
  path: string;
  children?: FileNode[];
}

export interface TablePage {
  columns: string[];
  rows: string[][];
  totalRows: number;
  page: number;
  pageSize: number;
}

export interface Schema {
  tables: {
    name: string;
    description: string;
    rows: number;
    columns: {
      name: string;
      type: string;
      description: string;
      primaryKey: boolean;
      nullable: boolean;
      unique: boolean;
      references: string | null;
      allowedValues: string[] | null;
      template: string | null;
      pattern: string | null;
      min: string | null;
      max: string | null;
      notBefore: string | null;
    }[];
  }[];
}

export interface LogEntry {
  time: string;
  runId: string;
  agent: string;
  event: string;
  data: Record<string, unknown>;
  /** Line number in the log, from 0. */
  position: number;
}

/** Newest entries first. The token totals are of the whole log. */
export interface LogPage {
  entries: LogEntry[];
  page: number;
  pageSize: number;
  totalRows: number;
  inputTokens: number;
  outputTokens: number;
}

export interface RunResult {
  project: string;
  version: string;
  tables: { name: string; requestedRows: number; writtenRows: number }[];
  errors: string[];
}

export interface Activity {
  time: string;
  agent: string;
  event: string;
  tool?: string;
  params?: Record<string, unknown>;
  model?: string;
  tokens?: number;
  durationMs?: number;
  error?: string;
}

export type Language = "en" | "ar";

export interface UserMessage {
  id: string;
  role: "user";
  time: string;
  text: string;
  /** Missing in older chats, which are English. */
  language?: Language;
  /** Arabic messages only. */
  normalizedText?: string;
  englishText?: string;
  project?: string;
  version?: string;
  /** Export jobs tagged with @. */
  jobs?: { id: string; name: string }[];
  attachments: { name: string; size: number }[];
}

/** A clarifying question with answers to pick from. */
export interface Question {
  question: string;
  options: string[];
}

export type Status = "running" | "needs_input" | "replied" | "done" | "partial" | "rejected" | "failed";

export interface GenerationJob {
  index: number;
  rows: number;
  status: "queued" | "generating" | "generated" | "failed";
  failed?: number;
}

export interface AssistantMessage {
  id: string;
  role: "assistant";
  time: string;
  finishedAt?: string;
  project: string;
  status: Status;
  step: "guardrail" | "intake" | "research" | "generate";
  text: string;
  /** Language of the message this answers. */
  language?: Language;
  /** Arabic replies only: the text before translation. */
  englishText?: string;
  /** With needs_input: questions with answers to pick from. */
  questions?: Question[];
  /** In a guided chat, with needs_input: what the user is asked to confirm. */
  guide?: "schema" | "sample" | "rows";
  result?: RunResult;
  /** Runs larger than one job: each job's rows and status. */
  jobs?: GenerationJob[];
  /** Mermaid code. */
  diagram?: string;
  /** Rows read from the generated files, for "show me N records". */
  /** A SQL query the user asked for; it was not run. */
  sql?: string;
  records?: { table: string; columns: string[]; rows: string[][]; matched: number; total: number }[];
  /** Emails an integration wrote (drafts or sent). */
  emails?: Email[];
  activity: Activity[];
}

export interface Conversation {
  id: string;
  title: string;
  project: string;
  messages: (UserMessage | AssistantMessage)[];
}

export interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: string;
  status: Status;
}

export interface Attachment {
  name: string;
  size: number;
  text: string;
  truncated: boolean;
  /** Set for a schema attached by an @db: tag: the tag's text in the message box. */
  tag?: string;
}

export interface MessageInput {
  text: string;
  project?: string;
  /** A version of the tagged project, such as "v2". */
  version?: string;
  /** Starts a guided chat: schema, sample rows and row count are confirmed in turn. */
  guided?: boolean;
  /** Export job ids tagged with @, sent as context. */
  jobs?: string[];
  attachments: Attachment[];
}

export type Provider = "openai" | "gemini" | "local";

export interface Settings {
  provider: Provider;
  /** False when the provider in use has no key or model yet, so messages would fail. */
  ready: boolean;
  providers: Record<Provider, { model: string; savedKey: string | null; hasServerKey: boolean }> & { local: { baseUrl: string } };
}

/** `apiKey`: a new key, null to remove the saved one, or left out to keep it. */
export type SettingsInput = { provider: "openai" | "gemini"; apiKey?: string | null } | { provider: "local"; apiKey?: string | null; baseUrl: string; model: string };

export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => null);
  // A proxy failure has no JSON body, which means the server is down.
  if (!res.ok) throw new Error(body?.error ?? "Cannot reach the server. Is it running?");
  return body as T;
}

const query = (params: Record<string, string>) => new URLSearchParams(params).toString();

export const rawFileUrl = (path: string) => `/api/files/raw?${query({ path })}`;

/** Saves the file instead of showing it. */
export const fileDownloadUrl = (path: string) => `/api/files/raw?${query({ path, download: "1" })}`;

/** All tables of a version in one zip. */
export const downloadUrl = (project: string, version: string, format = "csv", dialect = "postgres") =>
  `/api/projects/${encodeURIComponent(project)}/download?${query({ version, format, ...(format === "sql" && { dialect }) })}`;

/** The PDF report of an export. */
export const reportUrl = (id: string) => `/api/exports/${encodeURIComponent(id)}/report`;

export const getFiles = () => request<FileNode[]>("/api/files");

export const getTable = (path: string, page: number, search: string, signal: AbortSignal) =>
  request<TablePage>(`/api/files/table?${query({ path, page: String(page), search })}`, { signal });

export const getSchema = (path: string, signal: AbortSignal) => request<Schema>(rawFileUrl(path), { signal });

const sendJson = <T>(method: string, url: string, body: unknown) =>
  request<T>(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const getConversations = () => request<ConversationSummary[]>("/api/conversations");

export const getConversation = (id: string) => request<Conversation>(`/api/conversations/${encodeURIComponent(id)}`);

/** Without an id, starts a new conversation. */
export const sendMessage = (message: MessageInput, id?: string) =>
  sendJson<Conversation>("POST", id ? `/api/conversations/${id}/messages` : "/api/conversations", message);

export const renameConversation = (id: string, title: string) =>
  sendJson<{ title: string }>("PATCH", `/api/conversations/${encodeURIComponent(id)}`, { title });

export const deleteConversation = (id: string) => request<null>(`/api/conversations/${encodeURIComponent(id)}`, { method: "DELETE" });

export const uploadAttachment = (file: File) =>
  request<Attachment>(`/api/attachments?${query({ name: file.name })}`, {
    method: "POST",
    // A fixed type, so the server does not parse .json files as a request body.
    headers: { "content-type": "application/octet-stream" },
    body: file,
  });

export const getSettings = () => request<Settings>("/api/settings");

export const saveSettings = (input: SettingsInput) => sendJson<Settings>("PUT", "/api/settings", input);

/** Models installed on a local server. */
export const getLocalModels = (baseUrl: string, apiKey?: string) => sendJson<string[]>("POST", "/api/settings/local-models", { baseUrl, apiKey });

export const getLogs = (path: string, page: number, signal: AbortSignal) =>
  request<LogPage>(`/api/files/logs?${query({ path, page: String(page) })}`, { signal });

export const renameProject = (project: string, name: string) =>
  sendJson<{ name: string }>("PATCH", `/api/projects/${encodeURIComponent(project)}`, { name });

/** Deletes the project folder with all its versions. */
export const deleteProject = (project: string) => request<null>(`/api/projects/${encodeURIComponent(project)}`, { method: "DELETE" });

export type Dialect = "postgres" | "mysql" | "sqlserver" | "oracle";

export interface Targets {
  /** Saved connections by name. Connection strings never reach the browser. */
  connections: {
    id: string; name: string; dialect: Dialect; projects: string[];
    /** The ETL agent can load into it (SQL Server, PostgreSQL, MySQL); the others get capacity checks only. */
    exportable: boolean;
    /** Databases whose schema was read as a reference; never export targets. */
    sources: string[];
  }[];
  projects: Record<string, { connectionId: string; connectionName: string; database: string; dialect?: Dialect }>;
}

export type TargetInput = { name: string; url: string; createDatabase: boolean } | { connectionId: string };

export type ExportStatus = "running" | "done" | "partial" | "failed";

export interface ExportTable {
  name: string;
  sourceRows: number;
  validRows: number;
  loadedRows: number;
  targetRows?: number;
  action?: "create" | "keep" | "empty" | "recreate";
  status: "waiting" | "loading" | "loaded" | "checked" | "mismatch" | "failed";
  issues: string[];
}

export interface BatchInfo {
  id: string;
  table: string;
  rows: number;
  firstRow: number;
  lastRow: number;
  tool: string;
  status: "queued" | "running" | "done" | "failed" | "split";
  attempts: number;
  durationMs?: number;
  error?: string;
  parent?: string;
}

export interface ExportSummary extends Omit<ExportJob, "tables" | "batches" | "activity"> {
  rows: number;
  totalRows: number;
  batchCount: number;
  failedBatches: number;
  retriedBatches: number;
}

export const getJobs = () => request<ExportSummary[]>("/api/jobs");

export interface ExportJob {
  id: string;
  name: string;
  project: string;
  version: string;
  target: { label: string; database: string; dialect: Dialect };
  status: ExportStatus;
  step?: string;
  startedAt: string;
  finishedAt?: string;
  tables: ExportTable[];
  batches: BatchInfo[];
  issues: string[];
  error?: string;
  capacity?: CapacityCheck;
  activity: Activity[];
}

/** The SQL agent's check before inserting: expected storage vs what the target has left. Bytes. */
export interface CapacityCheck {
  provider: Dialect;
  expectedBytes: number;
  tables: { name: string; rows: number; bytes: number }[];
  databaseBytes?: number;
  freedBytes: number;
  /** Ceilings the provider's tools found; the smallest decides. */
  limits: { name: string; bytes: number }[];
  /** Smallest ceiling plus space freed by replaced tables; unknown when the server does not tell. */
  availableBytes?: number;
  usage?: number;
  /** Decided in code: safe, warn (over 80% or unknown) or reject (does not fit). */
  decision: "safe" | "warn" | "reject";
  steps: { tool: string; found: string; error?: string }[];
  shortfallBytes?: number;
  /** How free space was measured, or why it could not be. */
  measuredBy: string;
  ok: boolean;
  summary: string;
}

export const addConnection = (name: string, dialect: Dialect, url: string) =>
  sendJson<{ id: string; name: string }>("POST", "/api/connections", { name, dialect, url });

export const getDatabases = (id: string) => request<string[]>(`/api/connections/${encodeURIComponent(id)}/databases`);

/** A database's design (no rows) as a .sql attachment to replicate. */
export const getSchemaReference = (id: string, database: string) =>
  request<Attachment & { tables: number }>(`/api/connections/${encodeURIComponent(id)}/schema?${query({ database })}`);

export const getCapacity = (project: string, version?: string) =>
  request<CapacityCheck & { version: string; target: string }>(`/api/projects/${encodeURIComponent(project)}/capacity${version ? `?${query({ version })}` : ""}`);

export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (Math.abs(n) >= 1024 && i < units.length - 1) (n /= 1024), i++;
  return `${i === 0 ? n : n.toFixed(n < 10 ? 2 : 1)} ${units[i]}`;
}

export const renameConnection = (id: string, name: string) => sendJson<{ name: string }>("PATCH", `/api/connections/${encodeURIComponent(id)}`, { name });

export const removeConnection = (id: string) => request<null>(`/api/connections/${encodeURIComponent(id)}`, { method: "DELETE" });

export const getTargets = () => request<Targets>("/api/targets");

export const setTarget = (project: string, input: TargetInput) =>
  sendJson<{ label: string; database: string; dialect: Dialect }>("PUT", `/api/projects/${encodeURIComponent(project)}/target`, input);

/** Without a version, exports the latest one. */
export const startExport = (project: string, version?: string) =>
  sendJson<ExportJob>("POST", `/api/projects/${encodeURIComponent(project)}/exports`, version ? { version } : {});

export const renameExport = (id: string, name: string) => sendJson<{ name: string }>("PATCH", `/api/exports/${encodeURIComponent(id)}`, { name });

export const getExport = (id: string) => request<ExportJob>(`/api/exports/${encodeURIComponent(id)}`);

/** Same rule as the server: "SaaS-dataset" becomes "saas_dataset". */
export function toDatabaseName(project: string): string {
  const name = project.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
  return /^[a-z]/.test(name) ? name : `db_${name}`.slice(0, 60);
}

export interface TableSummary {
  name: string;
  description: string;
  columns: number;
  rows: number | null;
  primaryKey: string[];
  references: string[];
}

export interface VersionSummary {
  version: string;
  createdAt: string;
  tables: TableSummary[];
  rows: number;
}

export interface ProjectDetail {
  name: string;
  latestVersion: string | null;
  tables: TableSummary[];
  versions: VersionSummary[];
  target: { label: string; database: string; dialect: Dialect } | null;
  exports: { id: string; name: string; version: string; status: ExportStatus; startedAt: string }[];
  exportCount: number;
}

export const getProject = (name: string) => request<ProjectDetail>(`/api/projects/${encodeURIComponent(name)}`);

export const getVersionSummary = (name: string, version: string) =>
  request<VersionSummary>(`/api/projects/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}`);

export type Domain = "healthcare" | "finance" | "ecommerce" | "saas" | "general";

export interface Breakdown {
  label: string;
  table: string;
  column: string;
  items: { value: string; count: number }[];
  total: number;
}

/** What a version is about and its key figures, worked out from its files. */
export interface Insights {
  domain: Domain;
  rows: number;
  tables: number;
  relationships: number;
  bytes: number;
  /** Share of cells with a value, 0 to 1. */
  completeness: number;
  figures: { label: string; value: number; source: string; table: string; decimals: number }[];
  breakdowns: Breakdown[];
}

export const getInsights = (name: string, version: string, signal: AbortSignal) =>
  request<Insights>(`/api/projects/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}/insights`, { signal });

/** The project page, or one of its versions. */
export const projectPage = (name: string, version?: string) => `/project/${encodeURIComponent(name)}${version ? `/data/${version}` : ""}`;

/** Page that shows a data file. */
export const filePage = (path: string) => `/files/${path.split("/").map(encodeURIComponent).join("/")}`;

export type IntegrationId = "gmail" | "jira";

export interface Integration {
  id: IntegrationId;
  name: string;
  description: string;
  enabled: boolean;
  connected: boolean;
  account?: string;
  connectedAt?: string;
  /** The server has an OAuth app for it, so "Authenticate" opens the sign-in page. */
  oauth: boolean;
  /** The MCP server it connects to. */
  url: string;
  /** The .env names of its OAuth app, for when oauth is false. */
  envNames: string;
}

const integrationUrl = (id: IntegrationId, rest = "") => `/api/integrations/${id}${rest}`;
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const getIntegrations = () => request<Integration[]>("/api/integrations");
export const setIntegrationEnabled = (id: IntegrationId, enabled: boolean) => request<Integration[]>(integrationUrl(id), json("PATCH", { enabled }));
export const disconnectIntegration = (id: IntegrationId) => request<Integration[]>(integrationUrl(id), { method: "DELETE" });
/** Opened in a popup; the server sends it on to the provider's sign-in page. */
export const integrationAuthUrl = (id: IntegrationId) => integrationUrl(id, "/auth");

/** An email an integration wrote, shown as a card. The body has **bold** marks. */
export interface Email {
  status: "draft" | "sent";
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  attachments: string[];
  url?: string;
  /** Set on a draft that can be sent from its card. */
  draftId?: string;
}

/** Sends a draft from its card; the click is the user's approval. */
export const sendEmail = (chat: string, messageId: string, index: number) =>
  request<Email>(`/api/conversations/${encodeURIComponent(chat)}/messages/${encodeURIComponent(messageId)}/emails/${index}/send`, { method: "POST" });
