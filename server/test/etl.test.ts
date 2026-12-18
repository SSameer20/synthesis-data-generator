import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { Column, Dataset, Table } from "../src/pipeline/schema.js";

// Set before importing: storage.ts and targets.ts read these on import.
const dir = await mkdtemp(path.join(tmpdir(), "etl-"));
process.env.DATA_DIR = dir;
process.env.TARGETS_CONFIG = path.join(dir, ".targets.json");
// An export saved by an older version: no name yet, a masked URL as label.
await writeFile(path.join(dir, "exports.json"), JSON.stringify([{
  id: "job-1", project: "shop", version: "v1", status: "partial", startedAt: "2026-01-01T00:00:00Z", finishedAt: "2026-01-01T00:00:05Z",
  target: { label: "postgresql://me:••••@db.example.com/shop", database: "shop", dialect: "postgres" },
  tables: [{ name: "orders", sourceRows: 7, validRows: 4, loadedRows: 4, targetRows: 4, action: "create", status: "checked", issues: [] }],
  batches: [{ id: "orders#1", table: "orders", rows: 4, firstRow: 1, lastRow: 4, tool: "run_queue", status: "split", attempts: 1, error: "connection reset" }],
  issues: ["orders: 3 rows were left out."], activity: [{ time: "", agent: "sql", event: "x", tool: "inspect_target" }],
}]));
const exportsModule = await import("../src/etl/exports.js");
const dialect = await import("../src/etl/dialect.js");
const { readSource, checkSource } = await import("../src/etl/source.js");
const { allowedTools, runEtl } = await import("../src/etl/etl-agent.js");
const { connect } = await import("../src/etl/database.js");
const targets = await import("../src/etl/targets.js");
const capacity = await import("../src/etl/capacity.js");
const decideModule = await import("../src/capacity/engine.js");
const introspect = await import("../src/etl/introspect.js");
after(() => rm(dir, { recursive: true }));

const col = (name: string, type: Column["type"], extra: Partial<Column> = {}): Column => ({
  name, type, description: "", primaryKey: false, nullable: false, unique: false, references: null,
  allowedValues: null, template: null, pattern: null, min: null, max: null, notBefore: null, ...extra,
});

const users: Table = {
  name: "users", description: "people", rows: 3,
  columns: [col("id", "uuid", { primaryKey: true }), col("email", "string", { unique: true }), col("active", "boolean"), col("joined", "datetime"), col("manager_id", "uuid", { references: "users", nullable: true })],
};
const orders: Table = {
  name: "orders", description: "orders", rows: 4,
  columns: [col("id", "integer", { primaryKey: true }), col("user_id", "uuid", { references: "users" }), col("total", "decimal"), col("placed_on", "date"), col("note", "string", { nullable: true })],
};
const dataset: Dataset = { tables: [users, orders] };

const U = ["8f0e6f8e-1111-4c1e-9c1e-000000000001", "8f0e6f8e-1111-4c1e-9c1e-000000000002", "8f0e6f8e-1111-4c1e-9c1e-000000000003"];
const usersCsv = `id,email,active,joined,manager_id
${U[0]},a@example.com,true,2025-01-02T03:04:05Z,${U[1]}
${U[1]},b@example.com,false,2025-02-03T04:05:06Z,
${U[2]},"c, quoted@example.com",true,2025-03-04T05:06:07Z,${U[0]}
`;
// The second id 3 repeats a key, id 4 has a bad number, id 5 misses its user: all three are left out.
const ordersCsv = `id,user_id,total,placed_on,note
1,${U[0]},10.50,2025-01-05,first
2,${U[1]},20,2025-12-31,
3,${U[2]},30.25,2025-06-15,"line ""quoted"""
3,${U[2]},99,2025-06-15,dupe
4,${U[0]},abc,2025-06-15,bad
5,,1,2025-06-15,no user
6,${U[1]},0.1,2024-02-29,leap
`;

async function writeVersion(project: string, version: string, data: Dataset, files: Record<string, string>) {
  const folder = path.join(dir, project, version);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "schema.json"), JSON.stringify(data));
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(folder, `${name}.csv`), text);
}

test("dialects: types, keys and inserts for Postgres and MySQL", () => {
  const pg = dialect.createTableSql("postgres", dataset, orders);
  assert.match(pg, /"user_id" UUID NOT NULL/); // takes the parent key's type
  assert.match(pg, /"total" NUMERIC NOT NULL/);
  assert.match(pg, /"note" TEXT,/);
  assert.match(pg, /PRIMARY KEY \("id"\)/);
  const my = dialect.createTableSql("mysql", dataset, users);
  assert.match(my, /`id` CHAR\(36\) NOT NULL/);
  assert.match(my, /`email` VARCHAR\(255\) NOT NULL/); // unique, so it can be indexed
  assert.match(my, /`joined` DATETIME NOT NULL/);
  assert.match(my, /UNIQUE \(`email`\)/);
  assert.match(dialect.insertSql("postgres", dataset, orders, 2), /\(\$6, \$7, \$8, \$9, \$10\)\nON CONFLICT DO NOTHING$/);
  assert.match(dialect.insertSql("mysql", dataset, orders, 1), /^INSERT IGNORE INTO `orders`/);
  assert.deepEqual(dialect.foreignKeys("postgres", dataset).map((f) => f.name), ["fk_users_manager_id", "fk_orders_user_id"]);
  assert.equal(dialect.toDbValue("mysql", users.columns[3], "2025-01-02T03:04:05Z"), "2025-01-02 03:04:05");
  assert.equal(dialect.toDbValue("mysql", users.columns[2], "true"), 1);
  assert.equal(dialect.normalize(users.columns[3], "2025-01-02 08:34:05+05:30"), "2025-01-02T03:04:05.000Z");
  assert.equal(dialect.normalize(orders.columns[2], "10.5000"), dialect.normalize(orders.columns[2], "10.50"));
  assert.equal(dialect.batchRows({ ...orders, columns: Array(300).fill(orders.columns[0]) }), 100);
});

test("SQL Server: types, keys, inserts, pages and connection strings", () => {
  const email = { ...users, columns: users.columns.map((c) => (c.name === "email" ? { ...c, nullable: true } : c)) };
  const ddl = dialect.createTableSql("sqlserver", { tables: [email, orders] }, email);
  for (const part of ["[id] UNIQUEIDENTIFIER NOT NULL", "[email] NVARCHAR(255)", "[active] BIT NOT NULL", "[joined] DATETIME2(0) NOT NULL", "PRIMARY KEY ([id])"]) assert.ok(ddl.includes(part), ddl);
  // Two empty cells are fine in a unique column, as in the other databases.
  assert.match(ddl, /\n\);\nCREATE UNIQUE INDEX \[uq_users_email\] ON \[users\] \(\[email\]\) WHERE \[email\] IS NOT NULL$/);
  assert.match(dialect.createTableSql("sqlserver", dataset, users), /UNIQUE \(\[email\]\)/);
  const insert = dialect.insertSql("sqlserver", dataset, orders, 500);
  assert.match(insert, /FROM OPENJSON\(@p1\) WITH \(\[id\] BIGINT '\$\[0\]', \[user_id\] UNIQUEIDENTIFIER '\$\[1\]'/);
  assert.match(insert, /WHERE NOT EXISTS \(SELECT 1 FROM \[orders\] AS x WHERE x\.\[id\] = v\.\[id\]\)$/);
  assert.deepEqual(dialect.insertParams("sqlserver", users, [[U[0], 'a"é', "true", "2025-01-02T03:04:05Z", ""]]), [JSON.stringify([[U[0], 'a"é', true, "2025-01-02 03:04:05", null]])]);
  assert.equal(dialect.limited("sqlserver", "SELECT [id] FROM [t] ORDER BY [id]", 5), "SELECT TOP (5) [id] FROM [t] ORDER BY [id]");
  assert.equal(dialect.quote("sqlserver", "a]b"), "[a]]b]");
  assert.equal(dialect.normalize(users.columns[3], new Date("2025-01-02T03:04:05Z")), "2025-01-02T03:04:05.000Z");

  const parse = (text: string) => targets.urlInput.parse(text);
  assert.equal(parse("Server=localhost,1433;Database=shop;User Id=sa;Password=P@ss/w#rd=1;TrustServerCertificate=True;"), "sqlserver://sa:P%40ss%2Fw%23rd%3D1@localhost:1433/shop?trustServerCertificate=true");
  assert.equal(parse("Data Source=.\\SQLEXPRESS;Initial Catalog=shop;User ID=sa;Password={a;b}"), "sqlserver://sa:a%3Bb@localhost/shop?instance=SQLEXPRESS");
  assert.equal(parse("jdbc:sqlserver://db.local:1433;databaseName=shop;user=sa;password=x;encrypt=false"), "sqlserver://sa:x@db.local:1433/shop?encrypt=false");
  assert.equal(parse("Server=tcp:x.database.windows.net,1433;Database=a b;User Id=u;Password=p;Encrypt=True"), "sqlserver://u:p@x.database.windows.net:1433/a%20b?encrypt=true");
  assert.equal(targets.canLoad("sqlserver://u:p@h/x") && !targets.canLoad("oracle://u:p@h/x"), true);
});

test("SQL Server: the agent empties, recreates, loads and links tables with T-SQL only", async () => {
  await writeVersion("mssql-shop", "v1", dataset, { users: usersCsv, orders: ordersCsv });
  const source = await readSource("mssql-shop", "v1");
  const rows: Record<string, any[]> = { users: [{ old: 1 }], orders: [] };
  const ran: string[] = [];
  // A small stand-in for the server. It answers what the agent asks; it does not check the SQL.
  const db: any = {
    dialect: "sqlserver", close: async () => {},
    query: async (sql: string, params: any[] = []) => {
      ran.push(sql);
      const table = /(?:FROM|INTO|TABLE) \[(\w+)\]/.exec(sql)?.[1]!;
      if (sql.includes("INFORMATION_SCHEMA.COLUMNS")) return [...users.columns.map((c) => ({ table_name: "users", column_name: c.name })), { table_name: "orders", column_name: "id" }];
      if (sql.includes("sys.foreign_keys")) return [{ table: "orders", name: "fk_orders_user_id", parent: "users" }, { table: "invoices", name: "fk_invoices_user", parent: "users" }, { table: "a", name: "other", parent: "b" }];
      if (sql.startsWith("TRUNCATE")) rows[table] = [];
      if (sql.startsWith("INSERT")) {
        const columns = source.dataset.tables.find((t) => t.name === table)!.columns;
        for (const r of JSON.parse(params[0])) if (!rows[table].some((x) => x.id === r[0])) rows[table].push(Object.fromEntries(columns.map((c, i) => [c.name, r[i]])));
      }
      if (sql.includes("NOT EXISTS") && sql.startsWith("SELECT COUNT")) return [{ n: 0 }];
      if (sql.startsWith("SELECT COUNT")) return [{ n: rows[table].length }];
      if (sql.startsWith("SELECT")) return sql.includes(" > @p1") ? [] : rows[table];
      return [];
    },
  };
  const ask = (async (schema: any) => schema.parse({ tool: schema.shape.tool.options[0], reason: "test" })) as any;
  const fits = async () => ({ ok: true, decision: "safe", summary: "", expectedBytes: 1, tables: [], steps: [], limits: [], freedBytes: 0 }) as any;
  const result = await runEtl(db, source, ask, () => {}, { onStep: () => {}, onTables: () => {} }, { checkCapacity: fits });
  assert.equal(result.ok, true, result.issues.join());
  assert.deepEqual(result.tables.map((t) => [t.name, t.action, t.targetRows]), [["users", "empty", 3], ["orders", "recreate", 4]]);
  const drops = ran.filter((s) => s.includes("DROP CONSTRAINT"));
  assert.deepEqual(drops.map((s) => /EXISTS \[(\w+)\]/.exec(s)![1]), ["fk_orders_user_id", "fk_invoices_user"]); // both block TRUNCATE and DROP
  assert.ok(ran.includes("TRUNCATE TABLE [users]") && ran.includes("DROP TABLE [orders]"));
  assert.deepEqual(ran.filter((s) => /\bLIMIT\b|CASCADE|ON CONFLICT|IGNORE|`|\$\d/.test(s)), []);
  if (process.env.TSQL_OUT) await writeFile(process.env.TSQL_OUT, JSON.stringify(ran));
});

test("SQL Server schema reference: types, keys and names from several schemas", async () => {
  const answers: [RegExp, any[]][] = [
    [/FROM sys\.tables/, [{ id: 1, schema: "dbo", name: "users", rows: "12", comment: "People" }, { id: 2, schema: "sales", name: "orders", rows: 5, comment: null }, { id: 3, schema: "sales", name: "users", rows: 0, comment: null }]],
    [/FROM sys\.columns/, [
      { id: 1, name: "id", type: "int", length: 4, precision: 10, scale: 0, nullable: false, comment: null },
      { id: 1, name: "email", type: "nvarchar", length: 300, precision: 0, scale: 0, nullable: false, comment: null },
      { id: 2, name: "user_id", type: "int", length: 4, precision: 10, scale: 0, nullable: true, comment: null },
      { id: 2, name: "total", type: "decimal", length: 9, precision: 12, scale: 2, nullable: true, comment: "with tax" },
      { id: 2, name: "note", type: "varchar", length: -1, precision: 0, scale: 0, nullable: true, comment: null },
      { id: 3, name: "id", type: "uniqueidentifier", length: 16, precision: 0, scale: 0, nullable: false, comment: null },
      { id: 99, name: "x", type: "int", length: 4, precision: 10, scale: 0, nullable: false, comment: null }]],
    [/FROM sys\.indexes/, [{ id: 1, name: "PK_users", isKey: true, column: "id" }, { id: 1, name: "UQ_email", isKey: false, column: "email" }]],
    [/FROM sys\.foreign_keys/, [{ id: 2, name: "FK_orders_users", column: "user_id", parent: 1, parentColumn: "id" }]],
    [/FROM sys\.check_constraints/, [{ id: 2, name: "CK_total", definition: "([total]>=(0))" }]],
  ];
  const db: any = { dialect: "sqlserver", query: async (sql: string) => answers.find(([p]) => p.test(sql))![1] };
  const sql = introspect.snapshotToSql(await introspect.readSchemaSnapshot(db, "prod"), "erp");
  for (const part of ["database prod (SQL Server)", "[email] nvarchar(150) NOT NULL", "[total] decimal(12,2)", "[note] varchar(max)", "CREATE TABLE [sales_users]", "CONSTRAINT [PK_users] PRIMARY KEY ([id])", "CONSTRAINT [UQ_email] UNIQUE ([email])", "CONSTRAINT [CK_total] CHECK ([total]>=(0))", "FOREIGN KEY ([user_id]) REFERENCES [users] ([id])", "-- orders.total: with tax"]) assert.ok(sql.includes(part), `${part}\n${sql}`);
  const { readSqlTables } = await import("../src/pipeline/sql-tables.js");
  const read = readSqlTables(sql).tables;
  assert.deepEqual(read.map((t) => t.name), ["users", "orders", "sales_users"]);
  assert.equal(read[1].columns[0].references, "users");
});

test("SQL is written for the right database", async () => {
  const { asksForSql, databaseFor } = await import("../src/pipeline/sql-query.js");
  for (const t of ["write a SQL Server query to get the top 5 users", "give me T-SQL for monthly revenue", "write a mssql query for users"]) assert.ok(asksForSql(t), t);
  for (const t of ["export this to SQL Server", "create a SQL Server database of shops"]) assert.ok(!asksForSql(t), t);
  assert.equal(databaseFor("CREATE TABLE a (id INT IDENTITY(1,1), n NVARCHAR(20))", "MySQL"), "SQL Server");
  assert.deepEqual([databaseFor("CREATE TABLE a (id INT)", "SQL Server"), databaseFor("")], ["SQL Server", "PostgreSQL"]);
});

test("source check leaves out rows the target would refuse", async () => {
  await writeVersion("shop", "v1", dataset, { users: usersCsv, orders: ordersCsv });
  const source = await readSource("shop", "v1");
  const checks = await checkSource(source);
  assert.deepEqual(checks.map((c) => [c.table, c.rows, c.valid]), [["users", 3, 3], ["orders", 7, 4]]);
  assert.deepEqual([checks[1].duplicateKeys, checks[1].badValues, checks[1].missingRequired], [1, 1, 1]);
  assert.equal(source.tables.get("users")!.rows.at(2)![1], "c, quoted@example.com");
});

test("tool order: code allows only safe next steps", () => {
  const base = { failed: [], retryRounds: 0, repairs: 0 };
  assert.deepEqual(allowedTools(base), ["inspect_target"]);
  const planned = { ...base, target: [], plan: { tables: [], statements: [] } };
  assert.deepEqual(allowedTools(planned), ["check_capacity"]); // storage is checked before the target is changed
  const fits = { expectedBytes: 1, tables: [], databaseBytes: 0, serverBytes: 0, freedBytes: 0, measuredBy: "", ok: true, summary: "" };
  assert.deepEqual(allowedTools({ ...planned, capacity: fits }), ["apply_schema"]);
  const loaded = { ...planned, capacity: fits, applied: true, sourceChecked: [], batches: [], ran: true };
  assert.deepEqual(allowedTools({ ...loaded, failed: [{ id: "x", payload: { table: "t", rows: [] }, attempts: 1 }] }), ["retry_failed", "quality_check"]);
  const quality = [{ table: "t", expected: 2, target: 1, missing: [1], mismatched: [], extra: 0 }];
  assert.deepEqual(allowedTools({ ...loaded, quality }), ["load_missing", "add_relationships"]);
  assert.deepEqual(allowedTools({ ...loaded, quality, repairs: 2 }), ["add_relationships"]);
});

test("capacity: storage estimated from the CSV values", async () => {
  await writeVersion("sized", "v1", dataset, { users: usersCsv, orders: ordersCsv });
  const source = await readSource("sized", "v1");
  for (const d of ["postgres", "mysql"] as const) {
    const tables = capacity.estimateStorage(d, source);
    assert.deepEqual(tables.map((t) => [t.name, t.rows]), [["users", 3], ["orders", 7]]);
    assert.ok(tables.every((t) => t.bytes > 100 && t.bytes < 5000), JSON.stringify(tables));
  }
  // Ten times the rows takes about ten times the space.
  const big = await readSource("sized", "v1");
  const s = big.tables.get("orders")!;
  const once = Array.from({ length: s.rows.length }, (_, i) => s.rows.at(i)!);
  s.rows = Array.from({ length: 10 }, () => once).flat();
  const [, small] = capacity.estimateStorage("postgres", source);
  const [, large] = capacity.estimateStorage("postgres", big);
  assert.ok(Math.abs(large.bytes / small.bytes - 10) < 0.5);
});

test("schema reference: catalog snapshot becomes CREATE TABLE statements", () => {
  const sql = introspect.snapshotToSql({
    database: "prod", dialect: "postgres",
    tables: [{ name: "users", rows: 1200, comment: "Customers" }, { name: "orders", rows: 5000, comment: null }],
    columns: [
      { table: "users", name: "id", type: "bigint", nullable: false, comment: null },
      { table: "users", name: "email", type: "character varying(120)", nullable: false, comment: "login, it's unique" },
      { table: "orders", name: "id", type: "bigint", nullable: false, comment: null },
      { table: "orders", name: "user_id", type: "bigint", nullable: true, comment: null },
    ],
    constraints: [
      { table: "users", name: "users_pkey", definition: "PRIMARY KEY (id)" },
      { table: "orders", name: "orders_user_fk", definition: "FOREIGN KEY (user_id) REFERENCES users(id)" },
    ],
  }, "prod-db");
  assert.match(sql, /CREATE TABLE "users" \(\n  "id" bigint NOT NULL,\n  "email" character varying\(120\) NOT NULL,\n  CONSTRAINT "users_pkey" PRIMARY KEY \(id\)\n\);/);
  assert.match(sql, /"user_id" bigint,\n  CONSTRAINT "orders_user_fk" FOREIGN KEY/);
  assert.match(sql, /-- users: about 1200 rows in the source\. Customers/);
  assert.match(sql, /COMMENT ON COLUMN "users"\."email" IS 'login, it''s unique';/);
});

test("export jobs: named, renamed, and described for the chat without connection details", () => {
  const job = exportsModule.getExport("job-1")!;
  assert.deepEqual([job.name, job.target.label], ["shop v1", "shop"]);
  assert.equal(exportsModule.renameExport("job-1", "Nightly shop load"), true);
  const text = exportsModule.describeExport("job-1")!;
  for (const part of ['Export job "Nightly shop load"', "database shop (postgres)", "- orders: 7, 4, 4, 4, create, checked", "orders#1 orders rows 1-4, 1 tries, split: connection reset", "3 rows were left out", "inspect_target"]) {
    assert.ok(text.includes(part), part);
  }
  assert.doesNotMatch(text, /example\.com|:\/\//);
});

test("a tagged job goes into the chat as context and keeps its project", async () => {
  const chats = await import("../src/conversations.js");
  const inputs: string[] = [];
  const ask = (async (schema: any, system: string, user: string) => {
    inputs.push(user);
    if (system.startsWith("You prepare")) {
      return schema.parse({ intent: "chat", request: "", questions: [], reply: "Three orders rows were left out.", showDiagram: false, diagramKind: null, mermaid: null, tables: [], removed: [], query: null });
    }
    return schema.parse({ allowed: true, reason: "ok" });
  }) as any;
  const conversation = await chats.sendMessage({ text: "", jobs: ["job-1"], attachments: [] }, undefined, ask);
  while (chats.isRunning(conversation)) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(conversation.project, "shop");
  assert.deepEqual((conversation.messages[0] as any).jobs, [{ id: "job-1", name: "Nightly shop load" }]);
  assert.ok(inputs.some((i) => i.includes("Explain how this export went") && i.includes("orders#1")));
  assert.equal((conversation.messages[1] as any).text, "Three orders rows were left out.");

  // Moving to another project in the same chat: the new one is told what came before.
  const { createProject } = await import("../src/pipeline/storage.js");
  const other = await createProject("warehouse");
  await chats.sendMessage({ text: "and here?", project: other, attachments: [] }, conversation, ask);
  while (chats.isRunning(conversation)) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.match(inputs.at(-1)!, /Current project: warehouse[\s\S]*about other projects:\n1\. project shop: "" -> Three orders rows were left out\. \[export jobs: Nightly shop load\]/);
});

test("export report: a PDF with every section; batch figures", async () => {
  const { exportReport, batchStats } = await import("../src/etl/report.js");
  const pdf = await exportReport(exportsModule.getExport("job-1")!);
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  assert.ok(pdf.length > 2000);
  const stats = batchStats([
    { id: "a", table: "t", rows: 10, firstRow: 1, lastRow: 10, tool: "run_queue", status: "done", attempts: 1, durationMs: 100 },
    { id: "b", table: "t", rows: 10, firstRow: 11, lastRow: 20, tool: "run_queue", status: "split", attempts: 1, error: "x" },
    { id: "b.1", table: "t", rows: 10, firstRow: 11, lastRow: 20, tool: "retry_failed", status: "done", attempts: 2, durationMs: 300, parent: "b" },
  ]);
  assert.deepEqual([stats.count, stats.done, stats.split, stats.retried, stats.averageMs, stats.minMs, stats.maxMs], [2, 2, 1, 1, 200, 100, 300]);
});

test("zip: streamed files and buffers survive a round trip", async () => {
  const { zipStream } = await import("../src/zip.js");
  const { execFileSync } = await import("node:child_process");
  const text = "id,name\n1,é\n".repeat(100_000);
  await writeFile(path.join(dir, "big.csv"), text);
  const chunks: Buffer[] = [];
  for await (const chunk of zipStream([{ name: "p-v1/users.csv", file: path.join(dir, "big.csv") }, { name: "p-v1/schema.json", data: Buffer.from("{}") }])) chunks.push(chunk);
  assert.ok(chunks.length > 4, "written in pieces");
  await writeFile(path.join(dir, "x.zip"), Buffer.concat(chunks));
  const unzip = (...args: string[]) => execFileSync("unzip", args, { maxBuffer: 1e8 }).toString();
  assert.match(unzip("-t", path.join(dir, "x.zip")), /No errors detected/);
  assert.equal(unzip("-p", path.join(dir, "x.zip"), "p-v1/users.csv"), text);
  assert.equal(unzip("-p", path.join(dir, "x.zip"), "p-v1/schema.json"), "{}");
});

test("names and masking", () => {
  assert.equal(targets.toDatabaseName("SaaS-dataset v2"), "saas_dataset_v2");
  assert.equal(targets.toDatabaseName("2024 sales"), "db_2024_sales");
  assert.equal(targets.maskUrl("postgresql://me:secret@db.example.com:5432/x?sslmode=require"), "postgresql://me:••••@db.example.com:5432/x");
  assert.equal(targets.urlInput.safeParse("https://example.com").success, false);
  assert.equal(targets.urlInput.safeParse("postgres://u:p@localhost/db").success, true);
});

// Needs a Postgres server: PG_TEST_URL=postgresql://user@localhost:5432/postgres npm test
// It creates one database named etltest_<pid>, and drops only that one at the end.
const url = process.env.PG_TEST_URL;

test("live Postgres: lost writes, failing batches, bad rows and a changed schema are all handled", { skip: !url && "PG_TEST_URL not set" }, async () => {
  const project = `etltest-${process.pid}`;
  await writeVersion(project, "v1", dataset, { users: usersCsv, orders: ordersCsv });
  await assert.rejects(targets.addConnection("pg", "mysql", url!), /is PostgreSQL, not MySQL/);
  const saved = await targets.addConnection("local pg", "postgres", url!);
  await assert.rejects(targets.addConnection("other", "postgres", url!), /already saved as "local pg"/);
  const listed = targets.getPublicTargets();
  assert.deepEqual(listed.connections.map((c) => [c.id, c.name]), [[saved.id, "local pg"]]);
  assert.doesNotMatch(JSON.stringify(listed), /localhost|:\/\//); // nothing of the string reaches the browser
  const target = await targets.setTarget(project, { connectionId: saved.id });
  assert.equal(target.database, `etltest_${process.pid}`);
  assert.equal(target.label, `local pg / etltest_${process.pid}`);
  const db = await connect(target.url, 4);
  let copy: { database: string } | undefined;
  const asked: string[][] = [];
  const ask = (async (schema: any) => {
    asked.push(schema.shape.tool.options);
    return schema.parse({ tool: schema.shape.tool.options[0], reason: "test" });
  }) as any;
  let batches: any[] = [];
  const events = { onStep: () => {}, onTables: () => {}, onBatches: (b: any[]) => (batches = b) };
  try {
    // The first insert into orders fails; the retry is lost (no error, nothing written).
    let ordersInserts = 0;
    const faulty = {
      ...db,
      query: async (sql: string, params?: unknown[]) => {
        if (sql.startsWith('INSERT INTO "orders"') && ++ordersInserts <= 2) {
          if (ordersInserts === 1) throw new Error("connection reset");
          return [];
        }
        return db.query(sql, params);
      },
    };
    // A server with almost no room left stops the export before any table is created.
    let seen: any;
    const tiny = async (...args: Parameters<typeof capacity.checkCapacity>) => {
      const real = await capacity.checkCapacity(...args);
      return decideModule.decide({ provider: "postgres", database: "x", tables: real.tables, steps: real.steps, metrics: { tableBytes: new Map(), limits: [{ name: "test disk", bytes: 100 }], notes: [], facts: {} } });
    };
    await assert.rejects(
      runEtl(db, await readSource(project, "v1"), ask, () => {}, { ...events, onCapacity: (c: any) => (seen = c) }, { checkCapacity: tiny }),
      /Rejected: not enough storage.*short by/,
    );
    assert.equal(seen.decision, "reject");
    assert.ok(seen.expectedBytes > 0 && seen.steps.some((s: any) => s.tool === "disk_free"));
    assert.equal((await db.query(`SELECT 1 FROM information_schema.tables WHERE table_name IN ('users', 'orders') AND table_schema = current_schema()`)).length, 0);

    // The real check reads the server's free disk through the connection (the test user is a superuser).
    const real = await capacity.checkCapacity(db, await readSource(project, "v1"), undefined);
    assert.ok(real.availableBytes! > 0 && real.limits.some((l) => /free disk/.test(l.name)), real.summary);
    assert.equal((await db.query(`SELECT 1 FROM pg_tables WHERE tablename LIKE 'sdg_df_%'`)).length, 0); // its helper table is gone

    const result = await runEtl(faulty as any, await readSource(project, "v1"), ask, () => {}, events);
    assert.equal(result.capacity!.decision, "safe");
    assert.ok(result.capacity!.availableBytes! > 0);
    assert.deepEqual(result.tables.map((t) => [t.name, t.targetRows]), [["users", 3], ["orders", 4]]);
    // The failed batch is split for the retry; the repair round has its own batch.
    const byTool = (tool: string) => batches.filter((b) => b.tool === tool).map((b) => [b.table, b.status]);
    assert.deepEqual(byTool("run_queue"), [["users", "done"], ["orders", "split"]]);
    assert.ok(byTool("retry_failed").every(([t, st]) => t === "orders" && st === "done"));
    assert.ok(batches.some((b) => b.tool === "load_missing" && b.status === "done"));
    assert.ok(batches.find((b) => b.status === "split").error === "connection reset");
    assert.ok(result.issues.every((i) => i.includes("left out")), result.issues.join("; "));
    assert.deepEqual(result.relationships!.added.sort(), ["fk_orders_user_id", "fk_users_manager_id"]);
    assert.ok(asked.some((o) => o.includes("retry_failed")) && asked.some((o) => o.includes("load_missing")), "the model chose at both branches");

    const [row] = await db.query<any>(`SELECT total, placed_on, note FROM orders WHERE id = 3`);
    assert.deepEqual([String(Number(row.total)), row.placed_on, row.note], ["30.25", "2025-06-15", 'line "quoted"']);
    const [user] = await db.query<any>(`SELECT email, active FROM users WHERE manager_id IS NULL`);
    assert.deepEqual([user.email, user.active], ["b@example.com", false]);

    // v2 drops a column: orders is created again, users is emptied and loaded again.
    const orders2 = { ...orders, columns: orders.columns.filter((c) => c.name !== "note") };
    await writeVersion(project, "v2", { tables: [users, orders2] }, { users: usersCsv, orders: ordersCsv.replace(/,("[^"]*"|[^,\n]*)$/gm, "") });
    const second = await runEtl(db, await readSource(project, "v2"), ask, () => {}, events);
    assert.deepEqual(second.tables.map((t) => [t.name, t.action, t.targetRows]), [["users", "empty", 3], ["orders", "recreate", 4]]);
    const columns = await db.query<any>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'orders'`);
    assert.equal(columns.some((c) => c.column_name === "note"), false);

    // Replicating: the loaded database read back as a schema reference.
    const snapshot = await introspect.readSchemaSnapshot(db, target.database);
    assert.deepEqual(snapshot.tables.map((t) => t.name), ["orders", "users"]);
    const sql = introspect.snapshotToSql(snapshot, "local pg");
    assert.match(sql, /CREATE TABLE "orders" \(\n  "id" bigint NOT NULL,/);
    assert.match(sql, /FOREIGN KEY \(user_id\) REFERENCES users\(id\)/);
    assert.ok((await introspect.listDatabases(db)).includes(target.database));
    // Once read as a source, it is never an export target: test data goes to its own database.
    targets.markSource(saved.id, target.database);
    await assert.rejects(exportsModule.startExport(project, "v2"), /schema was read as a reference/);
    copy = await targets.setTarget(project, { connectionId: saved.id });
    assert.equal(copy.database, `etltest_${process.pid}_test_data`);

    // The target database was dropped by hand: the next export creates it again and loads.
    const admin = await connect(url!);
    await admin.query(`DROP DATABASE "${copy.database}" WITH (FORCE)`);
    await admin.close();
    const job = await exportsModule.startExport(project, "v2", ask);
    while (exportsModule.getExport(job.id)!.status === "running") await new Promise((r) => setTimeout(r, 50));
    const finished = exportsModule.getExport(job.id)!;
    assert.equal(finished.status, "partial", finished.error); // loaded; only the bad source rows were left out
    assert.deepEqual(finished.tables.map((t) => [t.name, t.action, t.targetRows]), [["users", "create", 3], ["orders", "create", 4]]);
    assert.ok(finished.activity.some((a) => a.tool === "ensure_database" && /was missing; created/.test(a.event)));
  } finally {
    await db.close();
    const admin = await connect(url!);
    if (/^etltest_\d+$/.test(target.database)) await admin.query(`DROP DATABASE IF EXISTS "${target.database}"`);
    if (copy && /^etltest_\d+_test_data$/.test(copy.database)) await admin.query(`DROP DATABASE IF EXISTS "${copy.database}"`);
    await admin.close();
  }
});
