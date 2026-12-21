import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { Column, Dataset } from "../src/pipeline/schema.js";

const dir = await mkdtemp(path.join(tmpdir(), "data-"));
process.env.DATA_DIR = dir;
process.env.TARGETS_CONFIG = path.join(dir, ".targets.json");
const { FileRows, getCsvIndex, parseCsv, readChunks, readCsvPage, readRows, readRowsAt, sampleRows } = await import("../src/pipeline/csv.js");
const { readLogPage } = await import("../src/pipeline/log-pages.js");
const { detectDomain, getInsights } = await import("../src/insights.js");
const { planBatches, planJobs } = await import("../src/pipeline/orchestrator.js");
after(() => rm(dir, { recursive: true }));

const col = (name: string, type: Column["type"], extra: Partial<Column> = {}): Column => ({
  name, type, description: "", primaryKey: false, nullable: false, unique: false, references: null,
  allowedValues: null, template: null, pattern: null, min: null, max: null, notBefore: null, ...extra,
});

test("index: every way of reading gives the same rows as parsing the whole file", async () => {
  const quote = (s: string) => (/[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);
  for (const [name, count, text, ending] of [
    // Line breaks, quotes and multi-byte characters, over several read chunks.
    ["quoted", 30_000, (i: number) => `é "${i}",\nline ${"x".repeat(i % 90)}`, "\n"],
    ["plain", 60_000, (i: number) => `名 ${i} ${"y".repeat(i % 40)}`, ""],
    ["one", 1, () => "a", "\n"],
    ["edge", 64, () => "a", "\n"],
    ["none", 0, () => "", "\n"],
  ] as const) {
    const file = path.join(dir, `${name}.csv`);
    const content = ["id,text", ...Array.from({ length: count }, (_, i) => `${i},${quote(text(i))}`)].join("\n") + ending;
    await writeFile(file, content);
    const [header, ...rows] = parseCsv(content);
    const index = await getCsvIndex(file);
    assert.deepEqual([index.columns, index.rows], [header, count]);
    for (const start of [0, 63, 64, count - 65, count - 1, count, count + 10].filter((s) => s >= 0)) {
      assert.deepEqual(await readRows(index, start, 70), rows.slice(start, start + 70), `${name} from ${start}`);
    }
    const streamed: string[][] = [];
    for await (const chunk of readChunks(index)) streamed.push(...parseCsv(chunk));
    assert.deepEqual(streamed, rows);
    const lazy = new FileRows(index, [1, -1, 0]);
    for (const i of [0, 1023, 1024, count - 1].filter((i) => i >= 0 && i < count)) assert.deepEqual(lazy.at(i), [rows[i][1], "", rows[i][0]]);
    assert.equal(lazy.at(count), undefined);
    if (count > 1000) assert.deepEqual(await readRowsAt(index, [count - 1, 5, 900]), [rows[count - 1], rows[5], rows[900]]);
  }
});

test("search: pages, total, quotes, separators, and a changed file", async () => {
  const file = path.join(dir, "plain.csv");
  const page = await readCsvPage(file, 2, 50, "名 1");
  assert.deepEqual([page.totalRows, page.rows.length], [11_111, 50]); // 1, 10-19, 100-199, ...
  assert.equal((await readCsvPage(file, 1, 50, ",名")).totalRows, 0); // a separator is not part of a cell
  assert.equal((await readCsvPage(path.join(dir, "quoted.csv"), 1, 50, '"29999"')).totalRows, 1);
  await writeFile(file, "id,text\n1,new\n");
  assert.deepEqual((await readCsvPage(file, 1, 50, "new")).rows, [["1", "new"]]);
  assert.equal((await readCsvPage(file, 1, 50, "")).totalRows, 1);
  const stopped = AbortSignal.abort();
  await assert.rejects(readCsvPage(path.join(dir, "quoted.csv"), 1, 50, "never seen", stopped), { name: "AbortError" });
});

test("estimates use a spread sample of large tables", () => {
  const rows = Array.from({ length: 100_000 }, (_, i) => [String(i)]);
  const sample = sampleRows(rows);
  assert.equal(sample.length, 10_000);
  assert.deepEqual([sample[0][0], sample.at(-1)![0]], ["0", "99999"]);
  assert.equal(sampleRows(rows.slice(0, 10)).length, 10);
});

test("large tables use fewer, larger batches that cover every row once", () => {
  const table = (rows: number): Dataset => ({ tables: [{ name: "t", description: "", rows, columns: [col("id", "integer", { primaryKey: true })] }] });
  assert.equal(planBatches(table(10_000), "p", "v1").length, 10);
  for (const rows of [50_001, 1_234_567, 5_000_000]) {
    const batches = planBatches(table(rows), "p", "v1");
    assert.ok(batches.length <= 250, `${batches.length} batches`);
    let next = 0;
    for (const b of batches) {
      assert.equal(b.start, next);
      next += b.count;
    }
    assert.equal(next, rows);
  }
});

test("10 million rows are split into jobs of 2 million that keep column splits together", () => {
  const wide = Array.from({ length: 60 }, (_, i) => col(`c${i}`, "integer", { primaryKey: i === 0 }));
  const batches = planBatches({ tables: [{ name: "t", description: "", rows: 10_000_000, columns: wide }] }, "p", "v1");
  const jobs = planJobs(batches);
  assert.equal(jobs.length, 5);
  const rows = (job: typeof batches) => job.reduce((sum, b) => sum + (b.columnStart === 0 ? b.count : 0), 0);
  assert.deepEqual(jobs.map(rows), [2_000_000, 2_000_000, 2_000_000, 2_000_000, 2_000_000]);
  for (const job of jobs) for (const b of job) assert.ok(job.some((o) => o.start === b.start && o.columnStart !== b.columnStart));
  assert.equal(planJobs(planBatches({ tables: [{ name: "t", description: "", rows: 5000, columns: wide }] }, "p", "v1")).length, 1);
});

test("insights: domain, figures and breakdowns from the files", async () => {
  const clinic: Dataset = {
    tables: [
      { name: "patients", description: "", rows: 2, columns: [col("id", "integer", { primaryKey: true }), col("phone", "string", { nullable: true })] },
      { name: "Appointments", description: "", rows: 4, columns: [col("id", "integer", { primaryKey: true }), col("patient_id", "integer", { references: "patients" }), col("status", "string", { allowedValues: ["done", "no_show"] }), col("fee_cents", "integer")] },
    ],
  };
  assert.equal(detectDomain(clinic), "healthcare");
  assert.equal(detectDomain({ tables: [{ name: "planets", description: "", rows: 1, columns: [col("radius", "decimal")] }] }), "general");
  const folder = path.join(dir, "clinic", "v1");
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "schema.json"), JSON.stringify(clinic));
  await writeFile(path.join(folder, "patients.csv"), "id,phone\n1,\n2,555\n");
  await writeFile(path.join(folder, "Appointments.csv"), "id,patient_id,status,fee_cents\n1,1,done,1000\n2,1,done,2000\n3,2,no_show,3000\n4,2,done,4000\n");
  const insights = (await getInsights("clinic", "v1"))!;
  assert.deepEqual([insights.rows, insights.tables, insights.relationships, insights.completeness], [6, 2, 1, 0.95]);
  assert.deepEqual(insights.figures.map((f) => [f.label, f.value]), [["Patients", 2], ["Visits per patient", 2], ["Average bill", 25]]);
  assert.deepEqual(insights.breakdowns.map((b) => [b.label, b.items]), [["Visit status", [{ value: "done", count: 3 }, { value: "no_show", count: 1 }]]]);
  assert.equal(await getInsights("clinic", "v1"), insights); // cached
  assert.equal(await getInsights("clinic", "v9"), undefined);
  await rm(path.join(folder, "patients.csv"));
  assert.equal((await getInsights("clinic", "v1"))!.rows, 4);
});

test("logs: newest first in pages, totals, appended, half-written, damaged and replaced files", async () => {
  const file = path.join(dir, "logs.jsonl");
  const line = (i: number) => `${JSON.stringify({ time: "t", runId: "r", agent: "a", event: `é ${i}`, data: { inputTokens: 2, outputTokens: 1 } })}\n`;
  const events = async (page: number) => (await readLogPage(file, page, 10)).entries.map((e) => e.event);
  await writeFile(file, Array.from({ length: 25 }, (_, i) => line(i)).join(""));
  const first = await readLogPage(file, 1, 10);
  assert.deepEqual([first.totalRows, first.inputTokens, first.outputTokens, first.entries[0].event, first.entries[0].position], [25, 50, 25, "é 24", 24]);
  assert.deepEqual(await events(3), ["é 4", "é 3", "é 2", "é 1", "é 0"]);
  assert.deepEqual(await events(4), []);

  const next = line(25);
  await appendFile(file, next.slice(0, 20));
  assert.equal((await readLogPage(file, 1, 10)).totalRows, 25);
  await appendFile(file, `${next.slice(20)}{broken\n`);
  const pages = await Promise.all([readLogPage(file, 1, 10), readLogPage(file, 1, 10)]);
  for (const p of pages) assert.deepEqual([p.totalRows, p.inputTokens, p.entries[0].event, p.entries[1].event], [27, 52, "Unreadable line", "é 25"]);

  await writeFile(file, line(7));
  assert.deepEqual(await events(1), ["é 7"]);
  await writeFile(file, "");
  assert.deepEqual(await events(1), []);
});
