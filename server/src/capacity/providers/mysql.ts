import { connect } from "../../etl/database.js";
import { addLimit, formatBytes } from "../engine.js";
import type { Provider } from "../types.js";

const n = (v: unknown) => Number(v ?? 0);
const SIZE = "SUM(COALESCE(data_length, 0) + COALESCE(index_length, 0))";

export const mysql: Provider = {
  id: "mysql",
  label: "MySQL",
  protocols: ["mysql:"],
  size: {
    rowOverhead: 18, // record header 5 + transaction id 6 + roll pointer 7
    indexOverhead: 13,
    clusteredPrimaryKey: true,
    secondaryCarriesKey: true,
    indexesForeignKeys: true,
    valueBytes(column, raw, indexed) {
      if (raw === "") return 0;
      const len = Buffer.byteLength(raw, "utf8");
      switch (column.type) {
        case "integer": return 8;
        case "decimal": return 10;
        case "boolean": return 1;
        case "date": return 3;
        case "datetime": return 5;
        case "uuid": return 36;
        default: return len + (len < 255 || indexed ? 1 : 2);
      }
    },
  },
  async connect(url) {
    const db = await connect(url);
    return { provider: "mysql", query: db.query, close: db.close };
  },
  tools: [
    {
      name: "database_size",
      description: "Data and index size of the target schema (information_schema.tables)",
      required: true,
      async run(probe, metrics) {
        const [row] = await probe.query<{ n: string; free: string }>(`SELECT ${SIZE} AS n, SUM(COALESCE(data_free, 0)) AS free FROM information_schema.tables WHERE table_schema = database()`);
        metrics.databaseBytes = metrics.usedBytes = n(row?.n);
        return `schema is ${formatBytes(metrics.databaseBytes)}, ${formatBytes(n(row?.free))} free inside its tablespaces`;
      },
    },
    {
      name: "table_sizes",
      description: "Size of each table the load empties or replaces",
      required: true,
      async run(probe, metrics, { replacedTables }) {
        if (!replacedTables.length) return "no tables are replaced";
        const rows = await probe.query<{ name: string; n: string }>(
          "SELECT table_name AS name, COALESCE(data_length, 0) + COALESCE(index_length, 0) AS n FROM information_schema.tables WHERE table_schema = database()",
        );
        for (const r of rows) if (replacedTables.includes(r.name)) metrics.tableBytes.set(r.name, n(r.n));
        return `${metrics.tableBytes.size} replaced tables`;
      },
    },
    {
      name: "tablespace_limit",
      description: "Maximum size of the InnoDB system tablespace when it is capped (innodb_data_file_path ...:max:N)",
      required: true,
      async run(probe, metrics) {
        const [row] = await probe.query<{ path: string; perTable: string | number }>("SELECT @@innodb_data_file_path AS path, @@innodb_file_per_table AS perTable");
        const max = /:max:(\d+)([KMG])/i.exec(row?.path ?? "");
        // MySQL cannot read free disk space over SQL; file-per-table tables grow until the disk is full.
        metrics.notes.push("MySQL does not report free disk space over SQL");
        if (!max || Number(row.perTable)) return "no tablespace cap applies";
        const bytes = Number(max[1]) * { K: 1024, M: 1024 ** 2, G: 1024 ** 3 }[max[2].toUpperCase() as "K" | "M" | "G"];
        const [used] = await probe.query<{ n: string }>(`SELECT ${SIZE} AS n FROM information_schema.tables WHERE engine = 'InnoDB'`);
        addLimit(metrics, `room left under the system tablespace cap (${formatBytes(bytes)})`, bytes - n(used?.n));
        return `system tablespace capped at ${formatBytes(bytes)}`;
      },
    },
  ],
};
