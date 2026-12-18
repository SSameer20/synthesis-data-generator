import mssql from "mssql";
import mysql from "mysql2/promise";
import pg from "pg";
import { sqlServerConfig } from "../capacity/providers/sqlserver.js";

export type Dialect = "postgres" | "mysql" | "sqlserver";

export const PRODUCTS: Record<Dialect, string> = { postgres: "PostgreSQL", mysql: "MySQL", sqlserver: "SQL Server" };

/** One target database. All drivers look the same from here on. */
export interface Db {
  dialect: Dialect;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

const CONNECT_TIMEOUT_MS = 10_000;
/** SQL Server only: the driver gives up after 15 s by default, too short for CREATE DATABASE or a large table. */
const REQUEST_TIMEOUT_MS = 120_000;
/** Longer text needs NVARCHAR(MAX). */
const MAX_NVARCHAR = 4000;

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
  if (protocol === "sqlserver:" || protocol === "mssql:") return "sqlserver";
  throw new Error("Use a postgresql://, mysql:// or sqlserver:// connection string.");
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
  if (dialect === "sqlserver") {
    const pool = new mssql.ConnectionPool({ ...sqlServerConfig(url), requestTimeout: REQUEST_TIMEOUT_MS, pool: { max: size } });
    pool.on("error", () => {}); // an idle connection dropped; the next query reconnects
    await pool.connect().catch(async (error) => {
      await pool.close().catch(() => {});
      throw friendly(error);
    });
    return {
      dialect,
      async query<T>(sql: string, params: unknown[] = []) {
        const request = pool.request();
        params.forEach((p, i) => {
          if (typeof p === "string") request.input(`p${i + 1}`, mssql.NVarChar(p.length > MAX_NVARCHAR ? mssql.MAX : MAX_NVARCHAR), p);
          else request.input(`p${i + 1}`, p);
        });
        return ((await request.query(sql)).recordset ?? []) as T[]; // no recordset after DDL and inserts
      },
      close: () => pool.close(),
    };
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
  // SQL Server on a laptop or in a container has a certificate nobody signed.
  if (/certificate/i.test(e.message ?? "")) return new Error("The database server's certificate is not trusted. For a local or test server, add ?trustServerCertificate=true to the connection string.");
  if (e.code === "ELOGIN" && /cannot open database/i.test(e.message ?? "")) return new Error("The database in the connection string does not exist, or this user may not open it.");
  const known: Record<string, string> = {
    ELOGIN: "The database refused the user name or password.",
    ESOCKET: "Cannot reach the database server. Check the host and port, and that TCP/IP is enabled on SQL Server.",
    ETIMEOUT: "The database server did not answer in time.",
    EINSTLOOKUP: "The SQL Server instance was not found. Check its name, or use the port instead.",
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
