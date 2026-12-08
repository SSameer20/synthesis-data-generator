import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { AskLlm } from "../src/pipeline/llm.js";
import type { Column, Dataset } from "../src/pipeline/schema.js";

// storage.ts reads DATA_DIR on import, so set it before loading the pipeline.
const dir = await mkdtemp(path.join(tmpdir(), "pipeline-"));
process.env.DATA_DIR = dir;
const { runPipeline } = await import("../src/pipeline/orchestrator.js");
const { redactPii } = await import("../src/pipeline/guardrail.js");
const { checkCell, findSchemaProblems } = await import("../src/pipeline/schema.js");
const { projectExists } = await import("../src/pipeline/storage.js");
after(() => rm(dir, { recursive: true }));

const col = (name: string, type: Column["type"], extra: Partial<Column> = {}): Column => ({
  name, type, description: "", primaryKey: false, nullable: false, unique: false,
  references: null, allowedValues: null, pattern: null, min: null, max: null, example: "pro", ...extra,
});

const dataset: Dataset = {
  description: "test",
  tables: [
    {
      name: "subscription", description: "", rows: 2500, rules: [],
      columns: [
        col("id", "integer", { primaryKey: true }),
        col("user_id", "uuid", { references: "user" }),
        col("plan", "string", { allowedValues: ["free", "pro"] }),
      ],
    },
    {
      name: "user", description: "", rows: 10_000, rules: [],
      columns: [
        col("id", "uuid", { primaryKey: true }),
        col("manager_id", "uuid", { references: "user", nullable: true }),
        col("email", "string", { unique: true, pattern: "[^@ ]+@example\\.com", example: "a@example.com" }),
      ],
    },
    {
      name: "profile", description: "", rows: 10_000, rules: [],
      columns: [col("id", "string", { primaryKey: true }), col("user_id", "uuid", { references: "user", unique: true })],
    },
  ],
};

/** Always returns the same email and one invalid row per call. */
const fakeLlm = (overrides: { allowed?: boolean; failTable?: string } = {}): AskLlm => async (schema, _system, user) => {
  if (user.startsWith("<request>")) return schema.parse({ allowed: overrides.allowed ?? true, reason: "test" });
  if (!user.startsWith("Table ")) return schema.parse(dataset);
  if (overrides.failTable && user.startsWith(`Table ${overrides.failTable}:`)) throw new Error("model down");
  const count = Number(/exactly (\d+) rows/.exec(user)![1]);
  const row = { email: "a@example.com", plan: "pro" };
  return schema.parse({ rows: [{ email: "bad value", plan: "bad value" }, ...Array.from({ length: count }, () => row)] });
};

const readCsv = async (...parts: string[]) =>
  (await readFile(path.join(dir, ...parts), "utf8")).trimEnd().split("\n").map((line) => line.split(","));

test("10k rows: exact counts, one header, unique values, valid relations, then v2", async () => {
  const run = await runPipeline({ prompt: "users" }, fakeLlm());
  assert.deepEqual(run.errors, []);
  assert.equal(run.version, "v1");

  const [userHeader, ...users] = await readCsv(run.project, "v1", "user.csv");
  const [, ...subscriptions] = await readCsv(run.project, "v1", "subscription.csv");
  const [, ...profiles] = await readCsv(run.project, "v1", "profile.csv");
  assert.deepEqual(userHeader, ["id", "manager_id", "email"]);
  assert.deepEqual([users.length, subscriptions.length, profiles.length], [10_000, 2500, 10_000]);

  const ids = new Set(users.map((u) => u[0]));
  assert.equal(ids.size, 10_000);
  assert.equal(new Set(users.map((u) => u[2])).size, 10_000);
  assert.equal(new Set(subscriptions.map((s) => s[0])).size, 2500);
  assert.ok(subscriptions.every((s) => ids.has(s[1]) && s[2] === "pro"));
  assert.ok(users.every((u) => u[1] === "" || ids.has(u[1])));
  assert.equal(new Set(profiles.map((p) => p[1])).size, 10_000);
  assert.ok(profiles.every((p) => ids.has(p[1])));

  const next = await runPipeline({ prompt: "change", project: run.project }, fakeLlm());
  assert.deepEqual([next.project, next.version], [run.project, "v2"]);
  assert.equal((await readCsv(run.project, "v1", "user.csv")).length, 10_001);
  assert.equal((await readCsv(run.project, "v2", "user.csv")).length, 10_001);
});

test("a failing table is reported while others finish", async () => {
  const run = await runPipeline({ prompt: "x" }, fakeLlm({ failTable: "subscription" }));
  assert.equal(run.errors.length, 3);
  assert.deepEqual(run.tables.map((t) => t.writtenRows), [0, 10_000, 10_000]);
});

test("guardrail blocks and redacts", async () => {
  await assert.rejects(runPipeline({ prompt: "x" }, fakeLlm({ allowed: false })), /blocked/);
  const text = redactPii("jo@corp.com 4111 1111 1111 1111, 123-45-6789, (415) 555-2671, +14155552671; 10000 rows from 2024-01-01");
  assert.doesNotMatch(text, /corp|4111|6789|2671/);
  assert.match(text, /10000 rows from 2024-01-01/);
});

test("rules: bad relations, dates, slow patterns, unsafe project ids", async () => {
  const broken = structuredClone(dataset);
  broken.tables[0].columns[1].references = "missing";
  assert.match(findSchemaProblems(broken).join(), /unknown table/);
  assert.deepEqual(findSchemaProblems(dataset), []);
  const escaped = structuredClone(dataset);
  escaped.tables[1].columns[2].pattern = ".+@.+\\\\..+";
  assert.match(findSchemaProblems(escaped).join(), /escaping/);
  assert.ok(checkCell(col("d", "date"), "2024-02-31"));
  assert.equal(checkCell(col("d", "date", { min: "2024-01-01" }), "2024-02-29"), null);
  assert.ok(checkCell(col("s", "string", { pattern: "(a+)+" }), "a".repeat(40) + "!"));
  assert.equal(await projectExists("../server"), false);
});
