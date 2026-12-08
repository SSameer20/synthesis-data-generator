import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { AskLlm } from "../src/pipeline/llm.js";
import type { Intake } from "../src/pipeline/intake.js";
import type { Column, Dataset } from "../src/pipeline/schema.js";

// storage.ts reads DATA_DIR on import, so set it before loading the pipeline.
const dir = await mkdtemp(path.join(tmpdir(), "pipeline-"));
process.env.DATA_DIR = dir;
const pipeline = await import("../src/pipeline/orchestrator.js");
const { redactPii } = await import("../src/pipeline/guardrail.js");
const { checkCell, findSchemaProblems } = await import("../src/pipeline/schema.js");
const { createProject, projectExists, renameProject } = await import("../src/pipeline/storage.js");
const { listFiles, parseCsv, readCsvPage, resolveDataFile } = await import("../src/pipeline/files.js");
after(() => rm(dir, { recursive: true }));

/** Sends one message and expects data back. */
async function runPipeline(input: { prompt: string; project?: string }, ask: AskLlm) {
  const outcome = await pipeline.runPipeline({ ...input, project: input.project ?? (await createProject()) }, ask);
  assert.ok("result" in outcome);
  return outcome.result;
}

const col = (name: string, type: Column["type"], extra: Partial<Column> = {}): Column => ({
  name, type, description: "", primaryKey: false, nullable: false, unique: false, references: null,
  allowedValues: null, template: null, pattern: null, min: null, max: null, notBefore: null, ...extra,
});

const dataset: Dataset = {
  tables: [
    {
      name: "subscription", description: "", rows: 2500,
      columns: [
        col("id", "integer", { primaryKey: true }),
        col("user_id", "uuid", { references: "user" }),
        col("plan", "string", { allowedValues: ["free", "pro"] }),
        col("price", "decimal", { min: "0.10", max: "0.30" }),
        col("start_date", "date", { min: "2024-01-01", max: "2024-01-10" }),
        col("end_date", "date", { min: "2024-01-01", max: "2024-01-10", notBefore: "start_date" }),
      ],
    },
    {
      name: "user", description: "", rows: 10_000,
      columns: [
        col("id", "uuid", { primaryKey: true }),
        col("manager_id", "uuid", { references: "user", nullable: true }),
        col("first", "string", { template: "{first_name:lower}" }),
        col("email", "string", { unique: true, template: "{first_name:lower}.{seq}@example.com", pattern: "[a-z0-9]+\\.\\d{6}@example\\.com" }),
      ],
    },
    {
      name: "review", description: "", rows: 10_000,
      columns: [
        col("id", "string", { primaryKey: true }),
        col("user_id", "uuid", { references: "user", unique: true }),
        col("title", "string", { unique: true }),
        col("mood", "string", { allowedValues: ["good", "bad"] }),
      ],
    },
  ],
};

const plainIntake: Intake = { request: "rewritten", question: null, tables: [], removed: [] };

function fakeLlm(overrides: { allowed?: boolean; failText?: boolean; intake?: Partial<Intake>; datasets?: Dataset[] } = {}) {
  let calls = 0;
  const inputs: string[] = [];
  const ask: AskLlm = async (schema, system, user) => {
    calls++;
    inputs.push(user);
    if (system.startsWith("Summarize")) return schema.parse({ summary: "short summary" });
    if (system.startsWith("You prepare")) return schema.parse({ ...plainIntake, ...overrides.intake });
    if (user.includes("<request>")) return schema.parse({ allowed: overrides.allowed ?? true, reason: "test" });
    if (!user.startsWith("Table ")) return schema.parse(overrides.datasets?.shift() ?? dataset);
    if (overrides.failText) throw new Error("model down");
    return schema.parse({
      rows: [{ title: "x", mood: "invalid" }, ...Array.from({ length: 49 }, (_, i) => ({ title: `t${i}`, mood: "good" }))],
    });
  };
  return { ask, inputs, calls: () => calls };
}

const readCsv = async (...parts: string[]) =>
  (await readFile(path.join(dir, ...parts), "utf8")).trimEnd().split("\n").map((line) => line.split(","));

test("22.5k rows from 4 LLM calls: exact counts, rules and relations hold, then v2", async () => {
  const llm = fakeLlm();
  const run = await runPipeline({ prompt: "users" }, llm.ask);
  assert.deepEqual(run.errors, []);
  assert.equal(run.version, "v1");
  assert.equal(llm.calls(), 4);

  const [userHeader, ...users] = await readCsv(run.project, "v1", "user.csv");
  const [, ...subscriptions] = await readCsv(run.project, "v1", "subscription.csv");
  const [, ...reviews] = await readCsv(run.project, "v1", "review.csv");
  assert.deepEqual(userHeader, ["id", "manager_id", "first", "email"]);
  assert.deepEqual([users.length, subscriptions.length, reviews.length], [10_000, 2500, 10_000]);

  const ids = new Set(users.map((u) => u[0]));
  assert.equal(ids.size, 10_000);
  assert.equal(new Set(users.map((u) => u[3])).size, 10_000);
  assert.ok(users.every((u) => (u[1] === "" || ids.has(u[1])) && u[3].startsWith(`${u[2]}.`)));
  assert.equal(new Set(subscriptions.map((s) => s[0])).size, 2500);
  for (const [, userId, plan, price, start, end] of subscriptions) {
    assert.ok(ids.has(userId) && ["free", "pro"].includes(plan));
    assert.ok(Number(price) >= 0.1 && Number(price) <= 0.3, price);
    assert.ok(start >= "2024-01-01" && start <= end && end <= "2024-01-10", `${start} ${end}`);
  }
  assert.equal(new Set(reviews.map((r) => r[1])).size, 10_000);
  assert.equal(new Set(reviews.map((r) => r[2])).size, 10_000);
  assert.ok(reviews.every((r) => ids.has(r[1]) && r[3] === "good"));

  const next = await runPipeline({ prompt: "change", project: run.project }, fakeLlm().ask);
  assert.deepEqual([next.project, next.version], [run.project, "v2"]);
  assert.equal((await readCsv(run.project, "v1", "user.csv")).length, 10_001);
  assert.equal((await readCsv(run.project, "v2", "user.csv")).length, 10_001);
});

test("a failing table is reported while others finish", async () => {
  const llm = fakeLlm({ failText: true });
  const run = await runPipeline({ prompt: "x" }, llm.ask);
  assert.equal(run.errors.length, 10);
  assert.equal(llm.calls(), 6);
  assert.deepEqual(run.tables.map((t) => t.writtenRows), [2500, 10_000, 0]);
});

test("guardrail blocks and redacts", async () => {
  await assert.rejects(runPipeline({ prompt: "x" }, fakeLlm({ allowed: false }).ask), /blocked/);
  const text = redactPii("jo@corp.com 4111 1111 1111 1111, 123-45-6789, (415) 555-2671, +14155552671; 10000 rows from 2024-01-01");
  assert.doesNotMatch(text, /corp|4111|6789|2671/);
  assert.match(text, /10000 rows from 2024-01-01/);
});

test("rules: bad relations, templates, slow patterns, unsafe project ids", async () => {
  assert.deepEqual(findSchemaProblems(dataset), []);
  const problemsWith = (table: number, column: number, change: Partial<Column>) => {
    const copy = structuredClone(dataset);
    Object.assign(copy.tables[table].columns[column], change);
    return findSchemaProblems(copy).join();
  };
  assert.match(problemsWith(0, 1, { references: "missing" }), /unknown table/);
  assert.match(problemsWith(1, 3, { pattern: ".+@.+\\\\..+" }), /escaping/);
  assert.match(problemsWith(1, 3, { template: "{constructor}{seq}" }), /unknown placeholder/);
  assert.match(problemsWith(1, 3, { template: "{first_name}", pattern: null }), /needs \{seq\}/);
  assert.match(problemsWith(0, 5, { max: "2024-01-05" }), /max must be at least/);
  assert.ok(checkCell(col("s", "string", { pattern: "(a+)+" }), "a".repeat(40) + "!"));
  assert.equal(await projectExists("../server"), false);
});

test("file browser: parsing, tree, paging, search, safe paths", async () => {
  assert.deepEqual(parseCsv('a,b\n"x, ""y""\nz",\n'), [["a", "b"], ['x, "y"\nz', ""]]);
  assert.deepEqual(parseCsv('a\n""\nb'), [["a"], [""], ["b"]]);
  assert.deepEqual(parseCsv(""), []);

  const run = await runPipeline({ prompt: "x" }, fakeLlm().ask);
  const project = (await listFiles()).find((n) => n.name === run.project)!;
  assert.deepEqual(project.children!.map((n) => n.name), ["v1", "logs.jsonl", "schema.json"]);

  const file = resolveDataFile(`${run.project}/v1/user.csv`)!;
  const last = await readCsvPage(file, 200, 50, "");
  assert.deepEqual([last.totalRows, last.rows.length], [10_000, 50]);
  assert.equal((await readCsvPage(file, 1, 50, ".000042@")).totalRows, 1);
  for (const bad of ["../server/.env", `${run.project}/.state.json`, `${run.project}/../../x.json`, "/etc/passwd", ["a"], undefined]) {
    assert.equal(resolveDataFile(bad), null);
  }
});

const small = (...columns: Column[]): Dataset => ({
  tables: [{ name: "user", description: "", rows: 100, columns: [col("id", "integer", { primaryKey: true }), ...columns] }],
});
const readState = async (project: string) => JSON.parse(await readFile(path.join(dir, project, ".state.json"), "utf8"));

test("user columns are never dropped, and only optional ones may be empty", async () => {
  const tier = (nullable: boolean) => col("tier", "integer", { nullable });
  const first = fakeLlm({
    intake: { tables: [{ name: "user", columns: [{ name: "constructor", optional: false }, { name: "Nick Name", optional: true }] }] },
    datasets: [
      small(col("constructor", "integer", { nullable: true })), // forgets a column, so it is sent back
      small(col("constructor", "integer", { nullable: true }), col("Nick_Name", "boolean")),
    ],
  });
  const run = await runPipeline({ prompt: "x" }, first.ask);
  assert.ok(first.inputs.some((i) => i.includes('"Nick_Name" is missing')));
  const [header, ...rows] = await readCsv(run.project, "v1", "user.csv");
  assert.deepEqual(header, ["id", "constructor", "Nick_Name"]);
  assert.ok(rows.every((r) => /^\d+$/.test(r[1])));
  assert.ok(rows.some((r) => r[2] === ""));

  // v2 must keep existing columns unless the user removed them.
  const second = fakeLlm({ intake: { removed: ["user.Nick_Name"] }, datasets: [small(tier(false)), small(tier(false), col("constructor", "integer"))] });
  await runPipeline({ prompt: "x", project: run.project }, second.ask);
  assert.ok(second.inputs.some((i) => i.includes("user.constructor must be kept") && !i.includes("user.Nick_Name must")));
});

test("clarification: stores the question, resumes with the answer, stops after two", async () => {
  const project = await createProject();
  const asking = fakeLlm({ intake: { question: "What data?" }, datasets: [small(), small()] });
  const send = (prompt: string) => pipeline.runPipeline({ project, prompt }, asking.ask);
  assert.deepEqual(await send("make data for jo@corp.com"), { question: "What data?" });
  assert.deepEqual(await send("users"), { question: "What data?" });
  assert.ok(asking.inputs.at(-1)!.includes("make data for"));
  assert.ok("result" in (await send("whatever")));
  assert.deepEqual((await readState(project)).openRequests, []);

  const logs = await readFile(path.join(dir, project, "logs.jsonl"), "utf8");
  assert.doesNotMatch(logs + JSON.stringify(await readState(project)), /corp/);
  const events = logs.trim().split("\n").map((line) => JSON.parse(line).event);
  for (const event of ["Run started", "LLM call", "Waiting for user", "Rows written", "Run finished"]) assert.ok(events.includes(event), event);
});

test("a long conversation is compacted", async () => {
  const project = await createProject();
  for (let i = 0; i < 3; i++) await runPipeline({ project, prompt: "long ".repeat(500) }, fakeLlm({ datasets: [small()] }).ask);
  const state = await readState(project);
  assert.equal(state.summary, "short summary");
  assert.ok(JSON.stringify(state).length < 6000);
});

test("rename: unique ignoring case, valid names only", async () => {
  const [a, b] = [await createProject(), await createProject()];
  assert.equal(await renameProject(a, "My Shop"), true);
  assert.equal(await renameProject(b, "my shop"), false);
  assert.equal(await renameProject("My Shop", "my shop"), true);
  await assert.rejects(renameProject(b, "../x"));
  assert.equal(await projectExists("my shop"), true);
  assert.equal(await projectExists(a), false);
});
