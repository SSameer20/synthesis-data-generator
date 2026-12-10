import type { Db, Dialect } from "./database.js";
import { columnType, primaryKey } from "./dialect.js";
import type { Source } from "./source.js";
import type { SchemaPlan } from "./sql-agent.js";

/** Pages are never full, and tables carry free space and system columns: estimates are raised by this much. */
const FILL_FACTOR = 1.25;
/** Per row: Postgres tuple header and line pointer; InnoDB record header, transaction id and roll pointer. */
const ROW_OVERHEAD: Record<Dialect, number> = { postgres: 28, mysql: 18 };
/** Per index entry, besides the key itself. */
const INDEX_OVERHEAD: Record<Dialect, number> = { postgres: 16, mysql: 13 };

export interface TableEstimate {
  name: string;
  rows: number;
  /** Data and index bytes this table will take once loaded. */
  bytes: number;
}

/** What the SQL agent's check_capacity tool found. Bytes throughout. */
export interface CapacityCheck {
  /** Storage the rows will take: data plus indexes. */
  expectedBytes: number;
  tables: TableEstimate[];
  /** Size of the target database now. */
  databaseBytes: number;
  /** Size of every database on the server now (what a storage limit is compared to). */
  serverBytes: number;
  /** Space given back by tables the plan empties or replaces. */
  freedBytes: number;
  /** The storage limit of the connection, when one is set. */
  limitBytes?: number;
  /** limit - server size + freed space. Unknown without a limit: SQL cannot see free disk space. */
  availableBytes?: number;
  /** Bytes missing when the rows do not fit. */
  shortfallBytes?: number;
  ok: boolean;
  /** One line for people: expected vs available and the verdict. */
  summary: string;
}

const byteLength = (text: string) => Buffer.byteLength(text, "utf8");

/** Bytes one stored value takes, from the type the target column gets and the CSV text. */
function valueBytes(d: Dialect, type: string, raw: string): number {
  if (raw === "") return 0; // NULL: a bit in the row's null map
  const len = byteLength(raw);
  if (type === "BIGINT") return 8;
  if (type === "BOOLEAN") return 1;
  if (type === "DATE") return d === "postgres" ? 4 : 3;
  if (type === "TIMESTAMPTZ") return 8;
  if (type === "DATETIME") return 5;
  if (type === "UUID") return 16;
  if (type === "CHAR(36)") return 36;
  if (type === "NUMERIC") return 3 + Math.ceil(raw.replace(/[^0-9]/g, "").length / 4) * 2;
  if (type.startsWith("DECIMAL")) return 10;
  // Text: a 1-byte length below 127 bytes (Postgres) or 255 (MySQL), else longer.
  return len + (len < (d === "postgres" ? 127 : 255) ? 1 : d === "postgres" ? 4 : 2);
}

/** Estimated bytes per table once loaded, from the version's actual CSV values. */
export function estimateStorage(d: Dialect, source: Source): TableEstimate[] {
  return source.dataset.tables.map((table) => {
    const s = source.tables.get(table.name)!;
    const types = table.columns.map((c) => columnType(d, source.dataset, c));
    const columnBytes = table.columns.map(() => 0);
    for (const row of s.rows) table.columns.forEach((_, j) => (columnBytes[j] += valueBytes(d, types[j], row[j] ?? "")));
    const rows = s.rows.length;
    const data = rows * ROW_OVERHEAD[d] + columnBytes.reduce((a, b) => a + b, 0);
    // Average key size per row, for each index: the primary key, each UNIQUE, and (MySQL) each foreign key.
    const avg = (j: number) => (rows ? columnBytes[j] / rows : 0);
    const keys = primaryKey(table).map((c) => table.columns.indexOf(c));
    const pkBytes = keys.reduce((n, j) => n + avg(j), 0);
    const secondary = table.columns
      .map((c, j) => ({ c, j }))
      .filter(({ c }) => (c.unique && !(c.primaryKey && keys.length === 1)) || (d === "mysql" && !!c.references && !c.primaryKey));
    // InnoDB stores rows inside the primary key, and every secondary index entry carries the primary key.
    let index = d === "postgres" && keys.length ? rows * (pkBytes + INDEX_OVERHEAD[d]) : 0;
    for (const { j } of secondary) index += rows * (avg(j) + (d === "mysql" ? pkBytes : 0) + INDEX_OVERHEAD[d]);
    return { name: table.name, rows, bytes: Math.ceil((data + index) * FILL_FACTOR) };
  });
}

async function sizes(db: Db, tables: string[]): Promise<{ database: number; server: number; tables: Map<string, number> }> {
  const sum = (rows: { n: string | number | null }[]) => Number(rows[0]?.n ?? 0);
  if (db.dialect === "postgres") {
    const database = sum(await db.query("SELECT pg_database_size(current_database()) AS n"));
    // Databases the user may not connect to are left out instead of failing.
    const server = sum(await db.query("SELECT SUM(pg_database_size(datname)) AS n FROM pg_database WHERE has_database_privilege(datname, 'CONNECT')"));
    const found = await db.query<{ name: string; n: string }>(
      "SELECT c.relname AS name, pg_total_relation_size(c.oid) AS n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = current_schema() AND c.relkind = 'r'",
    );
    return { database, server, tables: new Map(found.filter((t) => tables.includes(t.name)).map((t) => [t.name, Number(t.n)])) };
  }
  const size = "SUM(COALESCE(data_length, 0) + COALESCE(index_length, 0))";
  const database = sum(await db.query(`SELECT ${size} AS n FROM information_schema.tables WHERE table_schema = database()`));
  const server = sum(await db.query(`SELECT ${size} AS n FROM information_schema.tables`));
  const found = await db.query<{ name: string; n: string }>(
    `SELECT table_name AS name, COALESCE(data_length, 0) + COALESCE(index_length, 0) AS n FROM information_schema.tables WHERE table_schema = database()`,
  );
  return { database, server, tables: new Map(found.filter((t) => tables.includes(t.name)).map((t) => [t.name, Number(t.n)])) };
}

export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (Math.abs(n) >= 1024 && i < units.length - 1) (n /= 1024), i++;
  return `${i === 0 ? n : n.toFixed(n < 10 ? 2 : 1)} ${units[i]}`;
}

/** Compares the estimate with what is left under the limit. Pure, so it can be tested without a database. */
export function compareCapacity(input: Omit<CapacityCheck, "availableBytes" | "shortfallBytes" | "ok" | "summary">): CapacityCheck {
  const { expectedBytes, limitBytes, serverBytes, freedBytes } = input;
  const need = `${formatBytes(expectedBytes)} for ${input.tables.reduce((n, t) => n + t.rows, 0)} rows`;
  const expected = `Expected ${need}`;
  if (limitBytes === undefined) {
    return {
      ...input, ok: true,
      summary: `${expected}; database now ${formatBytes(input.databaseBytes)}, server ${formatBytes(serverBytes)}. No storage limit is set for this connection, so free space is unknown (SQL cannot read free disk space); set one in Settings to block loads that do not fit.`,
    };
  }
  const availableBytes = Math.max(0, limitBytes - serverBytes + freedBytes);
  const ok = expectedBytes <= availableBytes;
  const shortfallBytes = ok ? undefined : expectedBytes - availableBytes;
  return {
    ...input, availableBytes, shortfallBytes, ok,
    summary: ok
      ? `${expected}; ${formatBytes(availableBytes)} available of a ${formatBytes(limitBytes)} limit. Enough space.`
      : `Not enough storage: expected ${need} but only ${formatBytes(availableBytes)} is available of a ${formatBytes(limitBytes)} limit (short by ${formatBytes(shortfallBytes!)}). Nothing was inserted. Free space on the server, raise the limit, or export fewer rows.`,
  };
}

/**
 * SQL agent tool check_capacity: estimated storage for the rows vs what the target has left.
 * Tables the plan empties or replaces give their space back first.
 */
export async function checkCapacity(db: Db, source: Source, plan: SchemaPlan | undefined, limitBytes: number | undefined): Promise<CapacityCheck> {
  const tables = estimateStorage(db.dialect, source);
  const replaced = (plan?.tables ?? []).filter((t) => t.action === "empty" || t.action === "recreate").map((t) => t.name);
  const now = await sizes(db, replaced);
  return compareCapacity({
    expectedBytes: tables.reduce((n, t) => n + t.bytes, 0),
    tables,
    databaseBytes: now.database,
    serverBytes: now.server,
    freedBytes: replaced.reduce((n, t) => n + (now.tables.get(t) ?? 0), 0),
    limitBytes,
  });
}

