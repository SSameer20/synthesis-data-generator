import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { convertTable, schemaSql } from "../src/formats.js";
import { checkCell, isXmlElement, type Column, type Dataset } from "../src/pipeline/schema.js";
import { normalize } from "../src/etl/dialect.js";

const dir = await mkdtemp(path.join(tmpdir(), "formats-"));
after(() => rm(dir, { recursive: true }));

const col = (name: string, type: Column["type"], extra: Partial<Column> = {}): Column => ({
  name, type, description: "", primaryKey: false, nullable: true, unique: false, references: null,
  allowedValues: null, template: null, pattern: null, min: null, max: null, notBefore: null, ...extra,
});
const dataset: Dataset = {
  tables: [{
    name: "events", description: "", rows: 2,
    columns: [col("id", "integer", { primaryKey: true, nullable: false }), col("active", "boolean"), col("note", "string"), col("payload", "json"), col("body", "xml")],
  }],
};
const table = dataset.tables[0];
const file = path.join(dir, "events.csv");
await writeFile(file, 'id,active,note,payload,body\n1,true,"it\'s <ok>","{""a"":1}",<msg><to>x</to></msg>\n2,false,,,\n');
const collect = async (format: Parameters<typeof convertTable>[3], dialect?: Parameters<typeof convertTable>[4]) => {
  let out = "";
  for await (const piece of convertTable(file, dataset, table, format, dialect)) out += piece;
  return out;
};

test("json and jsonl keep types and embed JSON columns", async () => {
  const rows = JSON.parse(await collect("json"));
  assert.deepEqual(rows[0], { id: 1, active: true, note: "it's <ok>", payload: { a: 1 }, body: "<msg><to>x</to></msg>" });
  assert.deepEqual(rows[1], { id: 2, active: false, note: null, payload: null, body: null });
  assert.equal((await collect("jsonl")).trim().split("\n").length, 2);
});

test("xml escapes text and embeds xml columns", async () => {
  const xml = await collect("xml");
  assert.match(xml, /<note>it&apos;s &lt;ok&gt;<\/note>/);
  assert.match(xml, /<body><msg><to>x<\/to><\/msg><\/body>/);
  assert.ok(isXmlElement(xml));
});

test("sql inserts per dialect, foreign keys apart", async () => {
  assert.match(await collect("sql", "postgres"), /\(1, TRUE, 'it''s <ok>', '\{"a":1\}', '<msg><to>x<\/to><\/msg>'\),\n\(2, FALSE, NULL, NULL, NULL\);/);
  assert.match(await collect("sql", "sqlserver"), /\(1, 1, N'it''s <ok>'/);
  const { tables, keys } = schemaSql(dataset, "postgres");
  assert.match(tables, /"payload" JSONB/);
  assert.match(tables, /"body" XML/);
  assert.equal(keys, "");
});

test("json and xml cells are checked", () => {
  assert.equal(checkCell(col("p", "json"), '{"a":[1,2]}'), null);
  assert.ok(checkCell(col("p", "json"), "hello"));
  assert.equal(checkCell(col("b", "xml"), "<a><b/></a>"), null);
  assert.ok(checkCell(col("b", "xml"), "<a><b></a>"));
  assert.ok(checkCell(col("b", "xml"), "<a/><b/>"));
  assert.equal(normalize(col("p", "json"), { b: 1, a: 2 }), normalize(col("p", "json"), '{"a": 2, "b": 1}'));
});
