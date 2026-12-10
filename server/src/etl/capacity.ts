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
  /** Size of every database on the server now. */
  serverBytes: number;
  /** Space given back by tables the plan empties or replaces. */
  freedBytes: number;
  /** Size of the disk holding the database's data directory, when it could be measured. */
  diskBytes?: number;
  /** Free space on that disk plus the space freed by replaced tables. Unknown when the server does not tell. */
  availableBytes?: number;
  /** Bytes missing when the rows do not fit. */
  shortfallBytes?: number;
  /** How free space was found, or why it could not be. */
  measuredBy: string;
  ok: boolean;
  /** One line for people: expected vs available and the verdict. */
  summary: string;
}

/** Free space on the database server's disk, read through the connection itself. */
export interface FreeSpace {
  freeBytes?: number;
  diskBytes?: number;
  /** How it was measured, or why it could not be. */
  how: string;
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

/** Parses `df -Pk` output: the last line's size and available columns, in KB. */
export function parseDf(output: string): { diskBytes: number; freeBytes: number } | undefined {
  const line = output.trim().split("\n").at(-1) ?? "";
  const m = /\s(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s/.exec(`${line} `);
  return m ? { diskBytes: Number(m[1]) * 1024, freeBytes: Number(m[3]) * 1024 } : undefined;
}

/**
 * Reads free disk space on the database host through the connection.
 * Postgres: runs `df` on its data directory with COPY FROM PROGRAM (superuser or pg_execute_server_program
 * plus pg_read_all_settings). The output goes through a short-lived table, because pool queries may use
 * different sessions. MySQL has no way to read free disk space over SQL.
 */
export async function measureFreeSpace(db: Db): Promise<FreeSpace> {
  if (db.dialect === "mysql") return { how: "MySQL does not report free disk space over SQL" };
  const [role] = await db.query<{ program: boolean; settings: boolean }>(
    `SELECT (r.rolsuper OR pg_has_role(current_user, 'pg_execute_server_program', 'MEMBER')) AS program,
            (r.rolsuper OR pg_has_role(current_user, 'pg_read_all_settings', 'MEMBER')) AS settings
     FROM pg_roles r WHERE r.rolname = current_user`,
  );
  if (!role?.program || !role.settings) {
    return { how: "the database user may not read the server's disk usage (needs superuser, or pg_execute_server_program and pg_read_all_settings)" };
  }
  const [{ dir }] = await db.query<{ dir: string }>("SELECT current_setting('data_directory') AS dir");
  const table = `sdg_df_${process.pid}_${Date.now()}`;
  const shell = `df -Pk -- '${dir.replaceAll("'", "'\\''")}'`;
  try {
    await db.query(`CREATE UNLOGGED TABLE "${table}" (line text)`);
    await db.query(`COPY "${table}" FROM PROGRAM '${shell.replaceAll("'", "''")}'`);
    const lines = await db.query<{ line: string }>(`SELECT line FROM "${table}"`);
    const df = parseDf(lines.map((l) => l.line).join("\n"));
    return df ? { ...df, how: "free space on the disk holding the database (df on the server)" } : { how: "the server's df output could not be read" };
  } catch (error) {
    return { how: `the server's disk usage could not be read (${error instanceof Error ? error.message : String(error)})` };
  } finally {
    await db.query(`DROP TABLE IF EXISTS "${table}"`).catch(() => {});
  }
}

/** Compares the estimate with the free space. Pure, so it can be tested without a database. */
export function compareCapacity(input: Omit<CapacityCheck, "availableBytes" | "shortfallBytes" | "ok" | "summary" | "measuredBy">, free: FreeSpace): CapacityCheck {
  const { expectedBytes, freedBytes } = input;
  const need = `${formatBytes(expectedBytes)} for ${input.tables.reduce((n, t) => n + t.rows, 0)} rows`;
  const base = { ...input, diskBytes: free.diskBytes, measuredBy: free.how };
  if (free.freeBytes === undefined) {
    return {
      ...base, ok: true,
      summary: `Expected ${need}; database now ${formatBytes(input.databaseBytes)}. Free space is unknown: ${free.how}. Make sure the server has at least ${formatBytes(expectedBytes)} free before loading.`,
    };
  }
  const availableBytes = free.freeBytes + freedBytes;
  const ok = expectedBytes <= availableBytes;
  const shortfallBytes = ok ? undefined : expectedBytes - availableBytes;
  const disk = free.diskBytes ? ` on a ${formatBytes(free.diskBytes)} disk` : "";
  return {
    ...base, availableBytes, shortfallBytes, ok,
    summary: ok
      ? `Expected ${need}; ${formatBytes(availableBytes)} available${disk}. Enough space.`
      : `Not enough storage: expected ${need} but only ${formatBytes(availableBytes)} is available${disk} (short by ${formatBytes(shortfallBytes!)}). Nothing was inserted. Free space on the database server, move it to a bigger disk, or export fewer rows.`,
  };
}

/**
 * SQL agent tool check_capacity: estimated storage for the rows vs the free space the server reports.
 * Tables the plan empties or replaces give their space back first.
 */
export async function checkCapacity(db: Db, source: Source, plan: SchemaPlan | undefined, measure: (db: Db) => Promise<FreeSpace> = measureFreeSpace): Promise<CapacityCheck> {
  const tables = estimateStorage(db.dialect, source);
  const replaced = (plan?.tables ?? []).filter((t) => t.action === "empty" || t.action === "recreate").map((t) => t.name);
  const now = await sizes(db, replaced);
  return compareCapacity({
    expectedBytes: tables.reduce((n, t) => n + t.bytes, 0),
    tables,
    databaseBytes: now.database,
    serverBytes: now.server,
    freedBytes: replaced.reduce((n, t) => n + (now.tables.get(t) ?? 0), 0),
  }, await measure(db));
}
