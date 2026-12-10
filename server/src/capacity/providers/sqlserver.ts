import mssql from "mssql";
import { addLimit, formatBytes } from "../engine.js";
import type { Provider } from "../types.js";

const PAGE = 8192;
const n = (v: unknown) => Number(v ?? 0);
/** Express edition caps each database at 10 GB of data. */
const EXPRESS_MAX = 10 * 1024 ** 3;

/** sqlserver://user:password@host:1433/database?encrypt=true&trustServerCertificate=true&instance=NAME */
export function sqlServerConfig(url: string): mssql.config {
  const u = new URL(url);
  const flag = (name: string, fallback: boolean) => (u.searchParams.has(name) ? /^(1|true|yes)$/i.test(u.searchParams.get(name)!) : fallback);
  return {
    server: u.hostname,
    port: u.port ? Number(u.port) : undefined,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.slice(1)) || undefined,
    connectionTimeout: 10_000,
    requestTimeout: 30_000,
    pool: { max: 1 },
    options: {
      encrypt: flag("encrypt", true),
      trustServerCertificate: flag("trustServerCertificate", false),
      instanceName: u.searchParams.get("instance") ?? undefined,
    },
  };
}

export const sqlserver: Provider = {
  id: "sqlserver",
  label: "SQL Server",
  protocols: ["sqlserver:", "mssql:"],
  size: {
    rowOverhead: 11, // row header 4, null bitmap and column count about 3, slot array 2, variable offsets
    indexOverhead: 9,
    clusteredPrimaryKey: true, // a primary key is clustered by default
    secondaryCarriesKey: true,
    indexesForeignKeys: false,
    valueBytes(column, raw) {
      if (raw === "") return 0;
      switch (column.type) {
        case "integer": return 8; // bigint
        case "decimal": return 13; // decimal(20,4)
        case "boolean": return 1; // bit, rounded up
        case "date": return 3;
        case "datetime": return 10; // datetimeoffset
        case "uuid": return 16; // uniqueidentifier
        default: return raw.length * 2 + 2; // nvarchar: UTF-16 plus a 2-byte offset
      }
    },
  },
  async connect(url) {
    const pool = await new mssql.ConnectionPool(sqlServerConfig(url)).connect();
    return {
      provider: "sqlserver",
      async query<T>(sql: string, params: unknown[] = []) {
        const request = pool.request();
        params.forEach((p, i) => request.input(`p${i + 1}`, p));
        return (await request.query(sql)).recordset as T[];
      },
      close: () => pool.close(),
    };
  },
  tools: [
    {
      name: "database_files",
      description: "Size, used space and max size of each data file (sys.database_files, FILEPROPERTY SpaceUsed)",
      required: true,
      async run(probe, metrics) {
        const files = await probe.query<{ name: string; size: number; maxSize: number; growth: number; used: number }>(
          `SELECT name, size, max_size AS maxSize, growth, FILEPROPERTY(name, 'SpaceUsed') AS used FROM sys.database_files WHERE type = 0`,
        );
        metrics.databaseBytes = files.reduce((t, f) => t + n(f.size) * PAGE, 0);
        metrics.usedBytes = files.reduce((t, f) => t + n(f.used) * PAGE, 0);
        const freeInFiles = metrics.databaseBytes - metrics.usedBytes;
        metrics.facts.freeInFiles = freeInFiles;
        // max_size -1 = grows until the disk is full; growth 0 = never grows beyond its size.
        const capped = files.every((f) => n(f.growth) === 0 || n(f.maxSize) !== -1);
        if (capped) {
          const room = files.reduce((t, f) => t + ((n(f.growth) === 0 ? n(f.size) : n(f.maxSize)) - n(f.used)) * PAGE, 0);
          addLimit(metrics, "room left in the data files up to their max size", room);
        }
        return `${files.length} data files, ${formatBytes(metrics.usedBytes)} used of ${formatBytes(metrics.databaseBytes)}${capped ? ", growth capped" : ", unlimited growth"}`;
      },
    },
    {
      name: "volume_free",
      description: "Free space on the volumes holding the data files (sys.dm_os_volume_stats; needs VIEW SERVER STATE)",
      required: true,
      async run(probe, metrics) {
        const volumes = await probe.query<{ mount: string; total: string; available: string }>(
          `SELECT DISTINCT vs.volume_mount_point AS mount, vs.total_bytes AS total, vs.available_bytes AS available
           FROM sys.database_files f CROSS APPLY sys.dm_os_volume_stats(DB_ID(), f.file_id) vs WHERE f.type = 0`,
        );
        if (!volumes.length) return "no volumes reported";
        const free = volumes.reduce((t, v) => t + n(v.available), 0);
        // Space already allocated inside the files can be used before they grow.
        addLimit(metrics, `free disk on ${volumes.map((v) => v.mount).join(", ")} plus free space inside the data files`, free + n(metrics.facts.freeInFiles));
        return volumes.map((v) => `${v.mount} ${formatBytes(n(v.available))} free of ${formatBytes(n(v.total))}`).join("; ");
      },
    },
    {
      name: "edition_limit",
      description: "Database size cap of the edition: Azure SQL Database MaxSizeInBytes, Express 10 GB",
      required: true,
      async run(probe, metrics) {
        const [row] = await probe.query<{ maxSize: string | null; engine: number; edition: string }>(
          `SELECT CAST(DATABASEPROPERTYEX(DB_NAME(), 'MaxSizeInBytes') AS bigint) AS maxSize,
                  CAST(SERVERPROPERTY('EngineEdition') AS int) AS engine, CAST(SERVERPROPERTY('Edition') AS nvarchar(128)) AS edition`,
        );
        const used = metrics.usedBytes ?? 0;
        if (row?.maxSize && n(row.maxSize) > 0) {
          addLimit(metrics, `room left under the database max size (${formatBytes(n(row.maxSize))})`, n(row.maxSize) - used);
          return `${row.edition}: max size ${formatBytes(n(row.maxSize))}`;
        }
        if (/express/i.test(row?.edition ?? "")) {
          addLimit(metrics, "room left under the Express edition's 10 GB per database", EXPRESS_MAX - used);
          return `${row.edition}: 10 GB per database`;
        }
        return `${row?.edition ?? "unknown edition"}: no size cap`;
      },
    },
    {
      name: "table_sizes",
      description: "Size of each table the load empties or replaces (sys.allocation_units)",
      required: true,
      async run(probe, metrics, { replacedTables }) {
        if (!replacedTables.length) return "no tables are replaced";
        const rows = await probe.query<{ name: string; pages: string }>(
          `SELECT t.name, SUM(a.total_pages) AS pages FROM sys.tables t JOIN sys.partitions p ON p.object_id = t.object_id
           JOIN sys.allocation_units a ON a.container_id = p.partition_id GROUP BY t.name`,
        );
        for (const r of rows) if (replacedTables.includes(r.name)) metrics.tableBytes.set(r.name, n(r.pages) * PAGE);
        return `${metrics.tableBytes.size} replaced tables`;
      },
    },
    {
      name: "log_space",
      description: "Transaction log size and use (sys.dm_db_log_space_usage; information only)",
      async run(probe) {
        const [row] = await probe.query<{ total: string; used: string }>("SELECT total_log_size_in_bytes AS total, used_log_space_in_bytes AS used FROM sys.dm_db_log_space_usage");
        return `log ${formatBytes(n(row?.used))} used of ${formatBytes(n(row?.total))}`;
      },
    },
  ],
};
