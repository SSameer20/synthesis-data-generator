import oracledb from "oracledb";
import { addLimit, formatBytes } from "../engine.js";
import type { Provider } from "../types.js";

const n = (v: unknown) => Number(v ?? 0);

/** oracle://user:password@host:1521/SERVICE_NAME */
export function oracleConfig(url: string): oracledb.ConnectionAttributes {
  const u = new URL(url);
  return {
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    connectString: `${u.hostname}:${u.port || 1521}/${decodeURIComponent(u.pathname.slice(1))}`,
    connectTimeout: 10,
  };
}

/** Oracle NUMBER: one exponent byte plus a byte per two digits. */
const numberBytes = (raw: string) => 1 + Math.ceil(raw.replace(/[^0-9]/g, "").replace(/^0+/, "").length / 2);

export const oracle: Provider = {
  id: "oracle",
  label: "Oracle",
  protocols: ["oracle:"],
  size: {
    rowOverhead: 5, // row header 3, row directory 2
    indexOverhead: 8, // rowid 6, entry header 2
    clusteredPrimaryKey: false,
    secondaryCarriesKey: false,
    indexesForeignKeys: false,
    valueBytes(column, raw) {
      if (raw === "") return 1; // a length byte, unless trailing
      const len = Buffer.byteLength(raw, "utf8");
      const body = (() => {
        switch (column.type) {
          case "integer":
          case "decimal": return numberBytes(raw);
          case "boolean": return 2; // NUMBER(1)
          case "date": return 7;
          case "datetime": return 13; // TIMESTAMP WITH TIME ZONE
          case "uuid": return 36; // VARCHAR2(36)
          default: return len;
        }
      })();
      return body + (body < 250 ? 1 : 3); // column length bytes
    },
  },
  async connect(url) {
    const connection = await oracledb.getConnection(oracleConfig(url));
    return {
      provider: "oracle",
      async query<T>(sql: string, params: unknown[] = []) {
        const result = await connection.execute(sql, params as oracledb.BindParameters, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        // Oracle returns upper-case column names; tools use lower case.
        return ((result.rows ?? []) as Record<string, unknown>[]).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.toLowerCase(), v]))) as T[];
      },
      close: () => connection.close(),
    };
  },
  tools: [
    {
      name: "schema_size",
      description: "Space the user's schema takes now (user_segments)",
      required: true,
      async run(probe, metrics) {
        const [row] = await probe.query<{ n: number }>("SELECT NVL(SUM(bytes), 0) AS n FROM user_segments");
        metrics.databaseBytes = metrics.usedBytes = n(row?.n);
        return `schema takes ${formatBytes(metrics.databaseBytes)}`;
      },
    },
    {
      name: "default_tablespace",
      description: "The tablespace new tables go to (user_users)",
      required: true,
      async run(probe, metrics) {
        const [row] = await probe.query<{ ts: string }>("SELECT default_tablespace AS ts FROM user_users");
        metrics.facts.tablespace = row.ts;
        return `tables go to ${row.ts}`;
      },
    },
    {
      name: "user_quota",
      description: "The user's quota on the default tablespace (user_ts_quotas; UNLIMITED TABLESPACE lifts it)",
      required: true,
      async run(probe, metrics) {
        const ts = String(metrics.facts.tablespace ?? "");
        const unlimited = await probe.query("SELECT 1 FROM session_privs WHERE privilege = 'UNLIMITED TABLESPACE'");
        if (unlimited.length) return "UNLIMITED TABLESPACE: no quota";
        const [quota] = await probe.query<{ used: number; max: number }>("SELECT bytes AS used, max_bytes AS max FROM user_ts_quotas WHERE tablespace_name = :1", [ts]);
        if (!quota) {
          addLimit(metrics, `quota on ${ts} (none granted)`, 0);
          return `no quota on ${ts}: the user cannot store rows there`;
        }
        if (n(quota.max) === -1) return `unlimited quota on ${ts}`;
        addLimit(metrics, `room left in the quota on ${ts} (${formatBytes(n(quota.max))})`, n(quota.max) - n(quota.used));
        return `quota ${formatBytes(n(quota.used))} used of ${formatBytes(n(quota.max))}`;
      },
    },
    {
      name: "tablespace_free",
      description: "Free space in the default tablespace, including autoextend room up to MAXSIZE (dba_free_space and dba_data_files, else user_free_space)",
      required: true,
      async run(probe, metrics) {
        const ts = String(metrics.facts.tablespace ?? "");
        try {
          const [free] = await probe.query<{ n: number }>("SELECT NVL(SUM(bytes), 0) AS n FROM dba_free_space WHERE tablespace_name = :1", [ts]);
          const [grow] = await probe.query<{ n: number }>(
            "SELECT NVL(SUM(CASE WHEN autoextensible = 'YES' THEN GREATEST(maxbytes - bytes, 0) ELSE 0 END), 0) AS n FROM dba_data_files WHERE tablespace_name = :1",
            [ts],
          );
          addLimit(metrics, `free space in tablespace ${ts}, with autoextend`, n(free?.n) + n(grow?.n));
          return `${formatBytes(n(free?.n))} free in ${ts}, ${formatBytes(n(grow?.n))} more by autoextend`;
        } catch {
          // Without DBA views only the free extents are visible, not autoextend room: a lower bound.
          const [free] = await probe.query<{ n: number }>("SELECT NVL(SUM(bytes), 0) AS n FROM user_free_space WHERE tablespace_name = :1", [ts]);
          metrics.notes.push(`autoextend room of ${ts} is not visible without access to dba_data_files`);
          addLimit(metrics, `free extents in tablespace ${ts} (autoextend not visible)`, n(free?.n));
          return `${formatBytes(n(free?.n))} free in ${ts} (no DBA view access)`;
        }
      },
    },
    {
      name: "table_sizes",
      description: "Size of each table the load empties or replaces (user_segments)",
      required: true,
      async run(probe, metrics, { replacedTables }) {
        if (!replacedTables.length) return "no tables are replaced";
        const rows = await probe.query<{ name: string; n: number }>("SELECT segment_name AS name, SUM(bytes) AS n FROM user_segments WHERE segment_type LIKE 'TABLE%' GROUP BY segment_name");
        // Unquoted Oracle names are upper case.
        for (const t of replacedTables) {
          const found = rows.find((r) => r.name === t || r.name === t.toUpperCase());
          if (found) metrics.tableBytes.set(t, n(found.n));
        }
        return `${metrics.tableBytes.size} replaced tables`;
      },
    },
  ],
};
