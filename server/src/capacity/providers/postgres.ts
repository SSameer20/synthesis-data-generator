import { connect } from "../../etl/database.js";
import { addLimit, formatBytes } from "../engine.js";
import type { Probe, Provider } from "../types.js";

const n = (v: unknown) => Number(v ?? 0);

/** Parses `df -Pk` output: the last line's size and available columns, in KB. */
export function parseDf(output: string): { diskBytes: number; freeBytes: number } | undefined {
  const line = output.trim().split("\n").at(-1) ?? "";
  const m = /\s(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s/.exec(`${line} `);
  return m ? { diskBytes: Number(m[1]) * 1024, freeBytes: Number(m[3]) * 1024 } : undefined;
}

const textBytes = (raw: string) => {
  const len = Buffer.byteLength(raw, "utf8");
  return len + (len < 127 ? 1 : 4);
};

export const postgres: Provider = {
  id: "postgres",
  label: "PostgreSQL",
  protocols: ["postgres:", "postgresql:"],
  size: {
    rowOverhead: 28, // tuple header 24 + line pointer 4
    indexOverhead: 16,
    clusteredPrimaryKey: false,
    secondaryCarriesKey: false,
    indexesForeignKeys: false,
    valueBytes(column, raw) {
      if (raw === "") return 0;
      switch (column.type) {
        case "integer": return 8;
        case "decimal": return 3 + Math.ceil(raw.replace(/[^0-9]/g, "").length / 4) * 2;
        case "boolean": return 1;
        case "date": return 4;
        case "datetime": return 8;
        case "uuid": return 16;
        default: return textBytes(raw);
      }
    },
  },
  async connect(url) {
    const db = await connect(url);
    return { provider: "postgres", query: db.query, close: db.close };
  },
  tools: [
    {
      name: "database_size",
      description: "Size of the target database now (pg_database_size)",
      required: true,
      async run(probe, metrics) {
        const [row] = await probe.query<{ n: string }>("SELECT pg_database_size(current_database()) AS n");
        metrics.databaseBytes = metrics.usedBytes = n(row?.n);
        return `database is ${formatBytes(metrics.databaseBytes)}`;
      },
    },
    {
      name: "table_sizes",
      description: "Size of each table the load empties or replaces, with indexes and TOAST",
      required: true,
      async run(probe, metrics, { replacedTables }) {
        if (!replacedTables.length) return "no tables are replaced";
        const rows = await probe.query<{ name: string; n: string }>(
          `SELECT c.relname AS name, pg_total_relation_size(c.oid) AS n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
           WHERE s.nspname = current_schema() AND c.relkind = 'r'`,
        );
        for (const r of rows) if (replacedTables.includes(r.name)) metrics.tableBytes.set(r.name, n(r.n));
        return `${metrics.tableBytes.size} replaced tables take ${formatBytes([...metrics.tableBytes.values()].reduce((a, b) => a + b, 0))}`;
      },
    },
    {
      name: "disk_free",
      description: "Free space on the disk holding the data directory (df through COPY FROM PROGRAM; needs superuser or pg_execute_server_program and pg_read_all_settings)",
      required: true,
      async run(probe, metrics) {
        const [role] = await probe.query<{ program: boolean; settings: boolean }>(
          `SELECT (r.rolsuper OR pg_has_role(current_user, 'pg_execute_server_program', 'MEMBER')) AS program,
                  (r.rolsuper OR pg_has_role(current_user, 'pg_read_all_settings', 'MEMBER')) AS settings
           FROM pg_roles r WHERE r.rolname = current_user`,
        );
        if (!role?.program || !role.settings) {
          metrics.notes.push("the database user may not read the server's disk usage (needs superuser, or pg_execute_server_program and pg_read_all_settings)");
          return "not allowed for this user";
        }
        const [{ dir }] = await probe.query<{ dir: string }>("SELECT current_setting('data_directory') AS dir");
        const df = await runDf(probe, dir);
        if (!df) {
          metrics.notes.push("the server's df output could not be read");
          return "df output unreadable";
        }
        metrics.facts.diskBytes = df.diskBytes;
        addLimit(metrics, `free disk on the database server (${formatBytes(df.diskBytes)} disk)`, df.freeBytes);
        return `${formatBytes(df.freeBytes)} free of ${formatBytes(df.diskBytes)}`;
      },
    },
    {
      name: "tablespaces",
      description: "Size of each tablespace on the server (information only)",
      async run(probe) {
        const rows = await probe.query<{ name: string; n: string }>("SELECT spcname AS name, pg_tablespace_size(oid) AS n FROM pg_tablespace");
        return rows.map((r) => `${r.name} ${formatBytes(n(r.n))}`).join(", ");
      },
    },
    {
      name: "server_size",
      description: "Size of every database on the server the user may connect to (information only)",
      async run(probe) {
        const [row] = await probe.query<{ n: string }>("SELECT SUM(pg_database_size(datname)) AS n FROM pg_database WHERE has_database_privilege(datname, 'CONNECT')");
        return `all databases take ${formatBytes(n(row?.n))}`;
      },
    },
  ],
};

/** The df output goes through a short-lived table, because pooled queries may use different sessions. */
async function runDf(probe: Probe, dir: string) {
  const table = `sdg_df_${process.pid}_${Date.now()}`;
  const shell = `df -Pk -- '${dir.replaceAll("'", "'\\''")}'`;
  try {
    await probe.query(`CREATE UNLOGGED TABLE "${table}" (line text)`);
    await probe.query(`COPY "${table}" FROM PROGRAM '${shell.replaceAll("'", "''")}'`);
    const lines = await probe.query<{ line: string }>(`SELECT line FROM "${table}"`);
    return parseDf(lines.map((l) => l.line).join("\n"));
  } finally {
    await probe.query(`DROP TABLE IF EXISTS "${table}"`).catch(() => {});
  }
}
