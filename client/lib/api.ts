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

export type Run =
  | { status: "running"; step: "guardrail" | "intake" | "research" | "generate" }
  | { status: "needs_input"; question: string }
  | { status: "done" | "partial"; result: RunResult }
  | { status: "rejected" | "failed"; error: string };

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

export const getRun = (id: string) => request<Run>(`/api/runs/${id}`);

export const startRun = (prompt: string, project?: string) =>
  request<{ runId: string; project: string }>("/api/runs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt, project }),
  });

export async function getLogs(path: string, signal: AbortSignal): Promise<LogEntry[]> {
  const res = await fetch(rawFileUrl(path), { signal, cache: "no-store" });
  if (!res.ok) throw new Error("Cannot load the log.");
  return (await res.text()).split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

export const renameProject = (project: string, name: string) =>
  request<{ name: string }>(`/api/projects/${encodeURIComponent(project)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
