import type { Column } from "../pipeline/schema.js";

/** Database products the capacity tools know. The id is found from the connection string, never by the LLM. */
export type ProviderId = "postgres" | "mysql" | "sqlserver" | "oracle";

/** A read-only connection used by capacity tools. Every query is fixed SQL in a provider file. */
export interface Probe {
  provider: ProviderId;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

/** One ceiling on how much more the database can store, such as free disk or a quota. */
export interface Limit {
  /** Such as "free disk on the data volume" or "tablespace USERS quota". */
  name: string;
  bytes: number;
}

/** What the tools found. Filled step by step; every field is optional because servers differ in what they tell. */
export interface Metrics {
  /** Bytes the target database takes now (allocated files or segments). */
  databaseBytes?: number;
  /** Bytes of data and indexes actually used inside the database. */
  usedBytes?: number;
  /** Bytes of the given tables now: space given back when they are emptied or replaced. */
  tableBytes: Map<string, number>;
  /** Every ceiling found. Available space is the smallest of them. */
  limits: Limit[];
  /** Why a metric could not be read (missing privilege, unsupported edition). */
  notes: string[];
  /** Values one tool finds for the next, such as Oracle's default tablespace. */
  facts: Record<string, string | number>;
}

export interface ToolContext {
  /** Database (Postgres, MySQL, SQL Server) or schema (Oracle) being checked. */
  database: string;
  /** Tables that the load empties or replaces. */
  replacedTables: string[];
}

/** A deterministic tool: fixed SQL, parsed into metrics. Returns one line saying what it found. */
export interface CapacityTool {
  name: string;
  description: string;
  /** Runs even when the planner leaves it out: the decision needs it. */
  required?: boolean;
  run(probe: Probe, metrics: Metrics, context: ToolContext): Promise<string>;
}

/** How a product stores rows, for estimating the size of incoming records. */
export interface SizeModel {
  /** Header bytes per row. */
  rowOverhead: number;
  /** Bytes per index entry besides the key. */
  indexOverhead: number;
  /** Bytes one value takes; "" is NULL. */
  valueBytes(column: Column, raw: string, indexed: boolean): number;
  /** Rows live inside the primary key index (InnoDB, SQL Server clustered), so it costs no extra entry. */
  clusteredPrimaryKey: boolean;
  /** Secondary index entries carry the primary key (InnoDB, SQL Server). */
  secondaryCarriesKey: boolean;
  /** Foreign keys get an index of their own (MySQL). */
  indexesForeignKeys: boolean;
}

export interface Provider {
  id: ProviderId;
  label: string;
  /** URL schemes, such as "postgresql:". */
  protocols: string[];
  size: SizeModel;
  tools: CapacityTool[];
  connect(url: string): Promise<Probe>;
}

export type Decision = "safe" | "warn" | "reject";

export interface TableEstimate {
  name: string;
  rows: number;
  /** Data and index bytes once loaded. */
  bytes: number;
}

/** The capacity check's result. Bytes throughout. */
export interface CapacityCheck {
  provider: ProviderId;
  database: string;
  /** Storage the incoming rows will take: data plus indexes. */
  expectedBytes: number;
  tables: TableEstimate[];
  /** Size of the target database now. */
  databaseBytes?: number;
  usedBytes?: number;
  /** Space given back by tables the load empties or replaces. */
  freedBytes: number;
  /** Ceilings found; the smallest decides. */
  limits: Limit[];
  /** Smallest ceiling plus freed space. Unknown when no ceiling could be read. */
  availableBytes?: number;
  /** Bytes missing when the rows do not fit. */
  shortfallBytes?: number;
  /** Share of available space the rows take, 0 to 1+. */
  usage?: number;
  decision: Decision;
  /** Kept for older jobs and the UI: false only when rejected. */
  ok: boolean;
  /** How free space was found, or why it could not be. */
  measuredBy: string;
  /** Tools that ran, in order, with what each found. */
  steps: { tool: string; found: string; error?: string }[];
  /** One line for people: expected vs available and the decision. */
  summary: string;
}
