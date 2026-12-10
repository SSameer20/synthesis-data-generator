import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { Column, Dataset } from "../src/pipeline/schema.js";
import type { Probe } from "../src/capacity/types.js";

// Set before importing: storage.ts and targets.ts read these on import.
const dir = await mkdtemp(path.join(tmpdir(), "capacity-"));
process.env.DATA_DIR = dir;
process.env.TARGETS_CONFIG = path.join(dir, ".targets.json");
const capacity = await import("../src/capacity/index.js");
const engine = await import("../src/capacity/engine.js");
const { sqlserver, sqlServerConfig } = await import("../src/capacity/providers/sqlserver.js");
const { oracle, oracleConfig } = await import("../src/capacity/providers/oracle.js");
const { mysql } = await import("../src/capacity/providers/mysql.js");
const { postgres, parseDf } = await import("../src/capacity/providers/postgres.js");
after(() => rm(dir, { recursive: true }));

const MB = 1024 ** 2;
const GB = 1024 ** 3;

const col = (name: string, type: Column["type"], extra: Partial<Column> = {}): Column => ({
  name, type, description: "", primaryKey: false, nullable: false, unique: false, references: null,
  allowedValues: null, template: null, pattern: null, min: null, max: null, notBefore: null, ...extra,
});
const dataset: Dataset = {
  tables: [{ name: "users", description: "", rows: 1000, columns: [col("id", "integer", { primaryKey: true }), col("email", "string", { unique: true, template: "{first_name}@example.com" }), col("joined", "date")] }],
};

/** A fake connection: answers each fixed query by a piece of its SQL; records what ran. */
function fakeProbe(provider: Probe["provider"], answers: [RegExp, unknown[] | Error][]): Probe & { ran: string[] } {
  const ran: string[] = [];
  return {
    provider, ran,
    async query<T>(sql: string) {
      ran.push(sql);
      const hit = answers.find(([pattern]) => pattern.test(sql));
      if (!hit) throw new Error(`unexpected query: ${sql.slice(0, 60)}`);
      if (hit[1] instanceof Error) throw hit[1];
      return hit[1] as T[];
    },
    close: async () => {},
  };
}

const tenMb = [{ name: "users", rows: 1000, bytes: 10 * MB }];

test("provider comes from the connection string, never from the model", () => {
  assert.equal(capacity.providerFor("postgresql://u@h/db").id, "postgres");
  assert.equal(capacity.providerFor("mysql://u@h/db").id, "mysql");
  assert.equal(capacity.providerFor("sqlserver://u:p@h:1433/sales").id, "sqlserver");
  assert.equal(capacity.providerFor("mssql://u:p@h/sales").id, "sqlserver");
  assert.equal(capacity.providerFor("oracle://u:p@h:1521/ORCLPDB1").id, "oracle");
  assert.throws(() => capacity.providerFor("mongodb://h/db"), /Unsupported database "mongodb:"/);
  assert.deepEqual(
    [sqlServerConfig("sqlserver://sa:p%40ss@db.local:1433/sales?trustServerCertificate=true").password, sqlServerConfig("sqlserver://sa:x@db.local/sales").options?.trustServerCertificate],
    ["p@ss", false],
  );
  assert.equal(oracleConfig("oracle://scott:tiger@db.local/ORCLPDB1").connectString, "db.local:1521/ORCLPDB1");
});

test("decision in code: 10 MB into 20 MB is safe, into 11 MB a warning, into 5 MB rejected", () => {
  const metrics = (bytes?: number) => ({ tableBytes: new Map(), limits: bytes === undefined ? [] : [{ name: "free disk", bytes }], notes: [], facts: {} });
  const run = (bytes?: number) => engine.decide({ provider: "postgres", database: "shop", tables: tenMb, metrics: metrics(bytes), steps: [] });
  const safe = run(20 * MB);
  assert.deepEqual([safe.decision, safe.availableBytes, safe.usage], ["safe", 20 * MB, 0.5]);
  assert.match(safe.summary, /^Safe: expected 10\.0 MB for 1,000 rows; 20\.0 MB available \(free disk\), 50%/);
  assert.equal(run(11 * MB).decision, "warn");
  const reject = run(5 * MB);
  assert.deepEqual([reject.decision, reject.ok, reject.shortfallBytes], ["reject", false, 5 * MB]);
  assert.match(reject.summary, /^Rejected: not enough storage\. Expected 10\.0 MB .* only 5\.00 MB is available \(free disk\); short by 5\.00 MB\. Nothing was inserted/);
  const unknown = run(undefined);
  assert.equal(unknown.decision, "warn");
  assert.match(unknown.summary, /available storage is unknown/);
  // The smallest ceiling decides, and replaced tables give their space back.
  const both = engine.decide({
    provider: "oracle", database: "app", tables: tenMb, replacedTables: ["users"], steps: [],
    metrics: { tableBytes: new Map([["users", 4 * MB]]), limits: [{ name: "disk", bytes: 1 * GB }, { name: "quota", bytes: 8 * MB }], notes: [], facts: {} },
  });
  assert.deepEqual([both.decision, both.availableBytes, both.measuredBy], ["warn", 12 * MB, "quota"]);
});

test("estimates: deterministic, per product, from values or from the schema alone", () => {
  const rows = Array.from({ length: 100 }, (_, i) => [String(i + 1), `person${i}@example.com`, "2026-01-02"]);
  const sample = { table: dataset.tables[0], rows, count: 1_000_000 };
  const sizes = Object.fromEntries(capacity.PROVIDERS.map((p) => [p.id, engine.estimateTable(p.size, sample).bytes]));
  for (const bytes of Object.values(sizes)) assert.ok(bytes > 40 * MB && bytes < 200 * MB, JSON.stringify(sizes));
  assert.equal(engine.estimateTable(postgres.size, sample).bytes, sizes.postgres); // same input, same answer
  assert.ok(sizes.sqlserver > sizes.oracle, "nvarchar takes two bytes a character");
  const fromSchema = engine.estimateFromSchema(postgres.size, dataset, () => 1_000_000);
  assert.ok(Math.abs(fromSchema[0].bytes / sizes.postgres - 1) < 0.5, `${fromSchema[0].bytes} vs ${sizes.postgres}`);
});

test("SQL Server tools: data files, volume, Express cap; failing tool is noted", async () => {
  const probe = fakeProbe("sqlserver", [
    [/FROM sys\.database_files WHERE type = 0$/, [{ name: "sales", size: 25_600, maxSize: -1, growth: 8192, used: 12_800 }]], // 200 MB, 100 MB used
    [/dm_os_volume_stats/, [{ mount: "D:\\", total: String(100 * GB), available: String(5 * GB) }]],
    [/MaxSizeInBytes/, [{ maxSize: null, engine: 4, edition: "Express Edition (64-bit)" }]],
  ]);
  const check = await capacity.assess({ provider: sqlserver, probe, database: "sales", tables: tenMb });
  assert.deepEqual(check.steps.map((s) => s.tool), ["database_files", "volume_free", "edition_limit", "table_sizes"]);
  assert.equal(check.databaseBytes, 200 * MB);
  assert.deepEqual(check.limits.map((l) => [l.name.split(" ")[0], l.bytes]), [["free", 5 * GB + 100 * MB], ["room", 10 * GB - 100 * MB]]);
  assert.equal(check.decision, "safe");
  assert.ok(!probe.ran.some((sql) => /log_space/.test(sql)), "optional tools run only when chosen");

  // No VIEW SERVER STATE: the volume tool fails, the files' max size still decides.
  const capped = fakeProbe("sqlserver", [
    [/FROM sys\.database_files WHERE type = 0$/, [{ name: "sales", size: 1280, maxSize: 1280, growth: 0, used: 1200 }]], // 10 MB, 625 KB free
    [/dm_os_volume_stats/, new Error("VIEW SERVER STATE permission was denied")],
    [/MaxSizeInBytes/, [{ maxSize: null, engine: 3, edition: "Enterprise Edition" }]],
    [/dm_db_log_space_usage/, [{ total: String(8 * MB), used: String(MB) }]],
  ]);
  const short = await capacity.assess({ provider: sqlserver, probe: capped, database: "sales", tables: tenMb, tools: ["log_space"] });
  assert.equal(short.decision, "reject");
  assert.equal(short.steps.find((s) => s.tool === "volume_free")!.error, "VIEW SERVER STATE permission was denied");
  assert.match(short.steps.find((s) => s.tool === "log_space")!.found, /log 1\.00 MB used of 8\.00 MB/);
});

test("Oracle tools: quota and tablespace with autoextend; DBA views missing falls back", async () => {
  const probe = fakeProbe("oracle", [
    [/FROM user_segments$/, [{ n: 50 * MB }]],
    [/FROM user_users/, [{ ts: "USERS" }]],
    [/session_privs/, []],
    [/user_ts_quotas/, [{ used: 50 * MB, max: 80 * MB }]],
    [/dba_free_space/, [{ n: 10 * MB }]],
    [/dba_data_files/, [{ n: 2 * GB }]],
  ]);
  const check = await capacity.assess({ provider: oracle, probe, database: "APP", tables: tenMb });
  assert.deepEqual(check.limits.map((l) => l.bytes), [30 * MB, 10 * MB + 2 * GB]);
  assert.deepEqual([check.decision, check.availableBytes, check.measuredBy], ["safe", 30 * MB, "room left in the quota on USERS (80.0 MB)"]);

  const noDba = fakeProbe("oracle", [
    [/FROM user_segments$/, [{ n: 0 }]],
    [/FROM user_users/, [{ ts: "DATA" }]],
    [/session_privs/, [{ "1": 1 }]],
    [/dba_free_space/, new Error("ORA-00942: table or view does not exist")],
    [/user_free_space/, [{ n: 4 * MB }]],
  ]);
  const short = await capacity.assess({ provider: oracle, probe: noDba, database: "APP", tables: tenMb });
  assert.equal(short.decision, "reject");
  assert.match(short.summary, /only 4\.00 MB is available \(free extents in tablespace DATA \(autoextend not visible\)\)/);
});

test("MySQL: no free disk over SQL gives a warning, a capped system tablespace a limit", async () => {
  const open = fakeProbe("mysql", [
    [/table_schema = database\(\)$/, [{ n: String(MB), free: "0" }]],
    [/innodb_data_file_path/, [{ path: "ibdata1:12M:autoextend", perTable: 1 }]],
  ]);
  const check = await capacity.assess({ provider: mysql, probe: open, database: "shop", tables: tenMb });
  assert.equal(check.decision, "warn");
  assert.match(check.summary, /MySQL does not report free disk space over SQL/);
  const capped = fakeProbe("mysql", [
    [/table_schema = database\(\)$/, [{ n: String(MB), free: "0" }]],
    [/innodb_data_file_path/, [{ path: "ibdata1:12M:autoextend:max:512M", perTable: 0 }]],
    [/engine = 'InnoDB'/, [{ n: String(505 * MB) }]],
  ]);
  assert.equal((await capacity.assess({ provider: mysql, probe: capped, database: "shop", tables: tenMb })).decision, "reject");
});

test("df output parsing", () => {
  assert.deepEqual(parseDf("Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s5 239362496 207781492 5933108 98% /Volumes/My Data"), { diskBytes: 239362496 * 1024, freeBytes: 5933108 * 1024 });
});

const url = process.env.PG_TEST_URL;

test("capacity agent: the model plans, code measures, decides and inserts", { skip: !url && "PG_TEST_URL not set" }, async () => {
  const { answerCapacity, asksCapacity } = await import("../src/capacity/agent.js");
  const targets = await import("../src/etl/targets.js");
  const exportsModule = await import("../src/etl/exports.js");
  const { connect } = await import("../src/etl/database.js");
  const project = `captest-${process.pid}`;
  const folder = path.join(dir, project, "v1");
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "schema.json"), JSON.stringify(dataset));
  await writeFile(path.join(dir, project, "schema.json"), JSON.stringify(dataset));
  await writeFile(path.join(folder, "users.csv"), `id,email,joined\n${Array.from({ length: 50 }, (_, i) => `${i + 1},p${i}@example.com,2026-01-02`).join("\n")}\n`);
  const saved = await targets.addConnection("local", "postgres", url!);
  const target = await targets.setTarget(project, { connectionId: saved.id });
  const asked: string[] = [];
  const answers = (insert: boolean, rows: number | null) => (async (schema: any, system: string) => {
    asked.push(system.slice(0, 20));
    if (schema.shape.target) return schema.parse({ target: "project_target", rows, insert, reason: "test" });
    if (schema.shape.tools) return schema.parse({ tools: ["server_size"], reason: "test" });
    return schema.parse({ tool: schema.shape.tool.options[0], reason: "test" }); // the ETL agent's choices
  }) as any;
  try {
    assert.ok(asksCapacity("does the database have space to insert these records?"));
    assert.ok(!asksCapacity("add a column for phone number"));

    const big = await answerCapacity(answers(true, 10_000_000_000), () => {}, "Can I insert 10 billion users? Load them.", project);
    assert.match(big.context, /Decision: (REJECT|WARN)/);
    assert.match(big.context, /scaled to 10,000,000,000 rows/);
    assert.match(big.context, /Insert not started/);
    assert.equal(big.exportId, undefined);

    const small = await answerCapacity(answers(true, null), () => {}, "Does the database have space for this data? If so insert it.", project);
    assert.match(small.context, /Decision: SAFE\. Safe: expected .* for 50 rows/);
    assert.match(small.context, /Tools run: database_size .*disk_free .*server_size/);
    assert.match(small.context, /Insert started/);
    let job = exportsModule.getExport(small.exportId!)!;
    while (job.status === "running") await new Promise((r) => setTimeout(r, 50)), (job = exportsModule.getExport(small.exportId!)!);
    assert.equal(job.status, "done", job.error);
    assert.equal(job.capacity!.decision, "safe");
  } finally {
    const admin = await connect(url!);
    if (/^captest_\d+$/.test(target.database)) await admin.query(`DROP DATABASE IF EXISTS "${target.database}" WITH (FORCE)`);
    await admin.close();
  }
});
