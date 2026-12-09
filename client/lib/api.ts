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

export interface UserMessage {
  id: string;
  role: "user";
  time: string;
  text: string;
  project?: string;
  attachments: { name: string; size: number }[];
}

/** A clarifying question with answers to pick from. */
export interface Question {
  question: string;
  options: string[];
}

export type Status = "running" | "needs_input" | "replied" | "done" | "partial" | "rejected" | "failed";

export interface AssistantMessage {
  id: string;
  role: "assistant";
  time: string;
  finishedAt?: string;
  project: string;
  status: Status;
  step: "guardrail" | "intake" | "research" | "generate";
  text: string;
  /** With needs_input: questions with answers to pick from. */
  questions?: Question[];
  result?: RunResult;
  /** Mermaid code. */
  diagram?: string;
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
}

export interface MessageInput {
  text: string;
  project?: string;
  attachments: Attachment[];
}

export type Provider = "openai" | "gemini";

export interface Settings {
  provider: Provider;
  providers: Record<Provider, { model: string; savedKey: string | null; hasServerKey: boolean }>;
}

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

export const saveSettings = (provider: Provider, apiKey?: string | null) => sendJson<Settings>("PUT", "/api/settings", { provider, apiKey });

export async function getLogs(path: string, signal: AbortSignal): Promise<LogEntry[]> {
  const res = await fetch(rawFileUrl(path), { signal, cache: "no-store" });
  if (!res.ok) throw new Error("Cannot load the log.");
  return (await res.text()).split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

export const renameProject = (project: string, name: string) =>
  sendJson<{ name: string }>("PATCH", `/api/projects/${encodeURIComponent(project)}`, { name });

/** Deletes the project folder with all its versions. */
export const deleteProject = (project: string) => request<null>(`/api/projects/${encodeURIComponent(project)}`, { method: "DELETE" });

/** Page that shows a data file. */
export const filePage = (path: string) => `/files/${path.split("/").map(encodeURIComponent).join("/")}`;
