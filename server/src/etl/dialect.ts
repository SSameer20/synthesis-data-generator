import { createHash } from "node:crypto";
import type { Column, Dataset, Table } from "../pipeline/schema.js";
import type { Dialect } from "./database.js";

/** Postgres allows 65,535 parameters per statement; stay well below it. */
const MAX_PARAMS = 30_000;
export const MAX_BATCH_ROWS = 500;

export const quote = (d: Dialect, name: string) => (d === "postgres" ? `"${name.replaceAll('"', '""')}"` : `\`${name.replaceAll("`", "``")}\``);

const placeholder = (d: Dialect, i: number) => (d === "postgres" ? `$${i}` : "?");

/** Rows per insert, so wide tables stay under the parameter limit. */
export const batchRows = (table: Table) => Math.max(1, Math.min(MAX_BATCH_ROWS, Math.floor(MAX_PARAMS / table.columns.length)));

export function primaryKey(table: Table): Column[] {
  return table.columns.filter((c) => c.primaryKey);
}

/** The column a foreign key points to: the parent's single primary key. */
export function referencedColumn(dataset: Dataset, column: Column): Column | undefined {
  const parent = dataset.tables.find((t) => t.name === column.references);
  const keys = parent ? primaryKey(parent) : [];
  return keys.length === 1 ? keys[0] : undefined;
}

/** Database type for a column. A foreign key takes its parent key's type, so the constraint can be added. */
export function columnType(d: Dialect, dataset: Dataset, column: Column): string {
  const target = column.references ? (referencedColumn(dataset, column) ?? column) : column;
  // MySQL cannot index TEXT without a length, so keys and short value lists get VARCHAR.
  const indexed = target.primaryKey || target.unique || !!column.references || column.unique || !!target.allowedValues;
  switch (target.type) {
    case "string":
      return indexed ? "VARCHAR(255)" : "TEXT";
    case "integer":
      return "BIGINT";
    case "decimal":
      return d === "postgres" ? "NUMERIC" : "DECIMAL(20,4)";
    case "boolean":
      return "BOOLEAN";
    case "date":
      return "DATE";
    case "datetime":
      return d === "postgres" ? "TIMESTAMPTZ" : "DATETIME";
    case "uuid":
      return d === "postgres" ? "UUID" : "CHAR(36)";
  }
}

/** CREATE TABLE with keys, NOT NULL and UNIQUE. Foreign keys are added after loading, see foreignKeys. */
export function createTableSql(d: Dialect, dataset: Dataset, table: Table): string {
  const lines = table.columns.map((c) => `  ${quote(d, c.name)} ${columnType(d, dataset, c)}${c.nullable && !c.primaryKey ? "" : " NOT NULL"}`);
  const keys = primaryKey(table);
  if (keys.length) lines.push(`  PRIMARY KEY (${keys.map((c) => quote(d, c.name)).join(", ")})`);
  for (const c of table.columns) if (c.unique && !(c.primaryKey && keys.length === 1)) lines.push(`  UNIQUE (${quote(d, c.name)})`);
  return `CREATE TABLE ${quote(d, table.name)} (\n${lines.join(",\n")}\n)`;
}

export interface ForeignKey {
  name: string;
  table: string;
  column: string;
  parent: string;
  parentColumn: string;
  sql: string;
}

/** Names fit both databases' 63/64 character limits and stay unique. */
function constraintName(table: string, column: string) {
  const name = `fk_${table}_${column}`;
  return name.length <= 60 ? name : `${name.slice(0, 51)}_${createHash("sha1").update(name).digest("hex").slice(0, 8)}`;
}

export function foreignKeys(d: Dialect, dataset: Dataset): ForeignKey[] {
  return dataset.tables.flatMap((table) =>
    table.columns.flatMap((c) => {
      const parentColumn = c.references ? referencedColumn(dataset, c) : undefined;
      if (!parentColumn) return [];
      const name = constraintName(table.name, c.name);
      return [{
        name, table: table.name, column: c.name, parent: c.references!, parentColumn: parentColumn.name,
        sql: `ALTER TABLE ${quote(d, table.name)} ADD CONSTRAINT ${quote(d, name)} FOREIGN KEY (${quote(d, c.name)}) REFERENCES ${quote(d, c.references!)} (${quote(d, parentColumn.name)})`,
      }];
    }),
  );
}

/** A CSV cell as a database value. Empty cells are NULL. */
export function toDbValue(d: Dialect, column: Column, raw: string | undefined): unknown {
  if (raw === undefined || raw === "") return null;
  switch (column.type) {
    case "boolean": {
      const yes = /^(true|t|yes|y|1)$/i.test(raw.trim());
      return d === "mysql" ? Number(yes) : yes;
    }
    case "datetime": {
      if (d === "postgres") return raw;
      // MySQL DATETIME has no time zone and no "T": store UTC.
      const time = new Date(raw);
      return Number.isNaN(time.getTime()) ? raw : time.toISOString().slice(0, 19).replace("T", " ");
    }
    default:
      return raw;
  }
}

/** Inserts many rows in one statement. Rows already there (same key) are skipped, so a retry never doubles a row. */
export function insertSql(d: Dialect, table: Table, rowCount: number): string {
  const columns = table.columns.map((c) => quote(d, c.name)).join(", ");
  let i = 0;
  const values = Array.from({ length: rowCount }, () => `(${table.columns.map(() => placeholder(d, ++i)).join(", ")})`).join(",\n");
  return d === "postgres"
    ? `INSERT INTO ${quote(d, table.name)} (${columns}) VALUES\n${values}\nON CONFLICT DO NOTHING`
    : `INSERT IGNORE INTO ${quote(d, table.name)} (${columns}) VALUES\n${values}`;
}

/** Turns values read back from either database into the same text as the CSV, for comparison. */
export function normalize(column: Column, value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  if (value instanceof Date) value = value.toISOString();
  const text = String(value);
  switch (column.type) {
    case "integer":
    case "decimal":
      return Number.isFinite(Number(text)) ? String(Number(text)) : text;
    case "boolean":
      return /^(true|t|yes|y|1)$/i.test(text) ? "true" : "false";
    case "date":
      return text.slice(0, 10);
    case "datetime": {
      // MySQL gives "2026-01-02 03:04:05" in UTC; Postgres "2026-01-02 03:04:05+00".
      const iso = text.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00");
      const time = Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(iso) ? iso : `${iso}Z`);
      return Number.isNaN(time) ? text : new Date(Math.floor(time / 1000) * 1000).toISOString();
    }
    case "uuid":
      return text.toLowerCase();
    default:
      return text;
  }
}
