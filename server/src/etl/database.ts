import mysql from "mysql2/promise";
import pg from "pg";

export type Dialect = "postgres" | "mysql";

/** One target database. Both drivers look the same from here on. */
export interface Db {
  dialect: Dialect;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

const CONNECT_TIMEOUT_MS = 10_000;

// Dates and times come back as text. As Date objects, a DATE would shift a day in time zones east of UTC.
const asText = (value: string) => value;
const pgTypes = {
  getTypeParser: ((oid: number, format?: "text" | "binary") =>
    [1082, 1114, 1184].includes(oid) ? asText : pg.types.getTypeParser(oid, format)) as typeof pg.types.getTypeParser,
};

export function dialectOf(url: string): Dialect {
  const protocol = new URL(url).protocol;
  if (protocol === "postgres:" || protocol === "postgresql:") return "postgres";
  if (protocol === "mysql:") return "mysql";
  throw new Error("Use a postgresql:// or mysql:// connection string.");
}

/** A pool of `size` connections. Callers must close it. */
export async function connect(url: string, size = 1): Promise<Db> {
  const dialect = dialectOf(url);
  if (dialect === "postgres") {
    const pool = new pg.Pool({ connectionString: url, max: size, connectionTimeoutMillis: CONNECT_TIMEOUT_MS, types: pgTypes });
    pool.on("error", () => {}); // an idle connection dropped; the next query reconnects
    const db: Db = {
      dialect,
      query: async (sql, params) => (await pool.query(sql, params as unknown[])).rows,
      close: () => pool.end(),
    };
    await db.query("SELECT 1").catch(async (error) => {
      await pool.end().catch(() => {});
      throw friendly(error);
    });
    return db;
  }
  // dateStrings: values come back as written, so checks compare text, not shifted time zones.
  const pool = mysql.createPool({ uri: url, connectionLimit: size, connectTimeout: CONNECT_TIMEOUT_MS, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true });
  const db: Db = {
    dialect,
    query: async <T,>(sql: string, params?: unknown[]) => (await pool.query(sql, params))[0] as T[],
    close: () => pool.end(),
  };
  await db.query("SELECT 1").catch(async (error) => {
    await pool.end().catch(() => {});
    throw friendly(error);
  });
  return db;
}

/** Driver errors without the password or a stack. */
export function friendly(error: unknown): Error {
  const e = error as { code?: string; message?: string };
  const known: Record<string, string> = {
    ECONNREFUSED: "Cannot reach the database server. Check the host and port.",
    ENOTFOUND: "The database host was not found.",
    ETIMEDOUT: "The database server did not answer in time.",
    "28P01": "The database refused the user name or password.",
    ER_ACCESS_DENIED_ERROR: "The database refused the user name or password.",
    "3D000": "The database in the connection string does not exist.",
    ER_BAD_DB_ERROR: "The database in the connection string does not exist.",
    "42501": "The database user lacks permission for this.",
  };
  return new Error((e.code && known[e.code]) || e.message?.replace(/\/\/[^@\s]*@/g, "//••••@") || String(error));
}
