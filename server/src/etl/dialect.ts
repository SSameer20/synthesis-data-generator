import { createHash } from "node:crypto";
import type { Column, Dataset, Table } from "../pipeline/schema.js";
import type { Dialect } from "./database.js";

/** Postgres allows 65,535 parameters per statement; stay well below it. */
const MAX_PARAMS = 30_000;
export const MAX_BATCH_ROWS = 500;

export function quote(d: Dialect, name: string): string {
  if (d === "postgres") return `"${name.replaceAll('"', '""')}"`;
  if (d === "sqlserver") return `[${name.replaceAll("]", "]]")}]`;
  return `\`${name.replaceAll("`", "``")}\``;
}

/** The i-th parameter of a statement, counted from 1. */
export const placeholder = (d: Dialect, i: number) => (d === "postgres" ? `$${i}` : d === "sqlserver" ? `@p${i}` : "?");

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
  if (d === "sqlserver") {
    switch (target.type) {
      case "string": return indexed ? "NVARCHAR(255)" : "NVARCHAR(MAX)";
      case "integer": return "BIGINT";
      case "decimal": return "DECIMAL(20,4)";
      case "boolean": return "BIT";
      case "date": return "DATE";
      case "datetime": return "DATETIME2(0)"; // UTC
      case "uuid": return "UNIQUEIDENTIFIER";
      case "json": return "NVARCHAR(MAX)"; // SQL Server stores JSON as text and reads it with OPENJSON / JSON_VALUE
      case "xml": return "XML";
    }
  }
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
    case "json":
      return d === "postgres" ? "JSONB" : "JSON";
    case "xml":
      return d === "postgres" ? "XML" : "LONGTEXT";
  }
}

/** CREATE TABLE with keys, NOT NULL and UNIQUE. Foreign keys are added after loading, see foreignKeys. */
export function createTableSql(d: Dialect, dataset: Dataset, table: Table): string {
  const lines = table.columns.map((c) => `  ${quote(d, c.name)} ${columnType(d, dataset, c)}${c.nullable && !c.primaryKey ? "" : " NOT NULL"}`);
  const keys = primaryKey(table);
  if (keys.length) lines.push(`  PRIMARY KEY (${keys.map((c) => quote(d, c.name)).join(", ")})`);
  const unique = table.columns.filter((c) => c.unique && !(c.primaryKey && keys.length === 1));
  // SQL Server counts NULL as a value in UNIQUE, so a second empty cell would fail. An index that skips them does not.
  const skipsNulls = (c: Column) => d === "sqlserver" && c.nullable;
  for (const c of unique) if (!skipsNulls(c)) lines.push(`  UNIQUE (${quote(d, c.name)})`);
  const indexes = unique.filter(skipsNulls).map((c) =>
    `;\nCREATE UNIQUE INDEX ${quote(d, constraintName(table.name, c.name, "uq"))} ON ${quote(d, table.name)} (${quote(d, c.name)}) WHERE ${quote(d, c.name)} IS NOT NULL`);
  return `CREATE TABLE ${quote(d, table.name)} (\n${lines.join(",\n")}\n)${indexes.join("")}`;
}

export interface ForeignKey {
  name: string;
  table: string;
  column: string;
  parent: string;
  parentColumn: string;
  sql: string;
}

/** Names fit every database's limit (63 characters in Postgres) and stay unique. */
function constraintName(table: string, column: string, prefix = "fk") {
  const name = `${prefix}_${table}_${column}`;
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
      // MySQL DATETIME and SQL Server DATETIME2 have no time zone and no "T": store UTC.
      const time = new Date(raw);
      return Number.isNaN(time.getTime()) ? raw : time.toISOString().slice(0, 19).replace("T", " ");
    }
    default:
      return raw;
  }
}

/**
 * Inserts many rows in one statement. Rows already there (same key) are skipped, so a retry never doubles a row.
 * Its parameters come from insertParams.
 */
export function insertSql(d: Dialect, dataset: Dataset, table: Table, rowCount: number): string {
  const columns = table.columns.map((c) => quote(d, c.name)).join(", ");
  if (d === "sqlserver") {
    // SQL Server allows only 2,100 parameters, so all rows travel as one JSON parameter (SQL Server 2016 and later).
    const keys = primaryKey(table).map((c) => `x.${quote(d, c.name)} = v.${quote(d, c.name)}`);
    return `INSERT INTO ${quote(d, table.name)} (${columns})
SELECT ${table.columns.map((c) => `v.${quote(d, c.name)}`).join(", ")}
FROM OPENJSON(${placeholder(d, 1)}) WITH (${table.columns.map((c, i) => `${quote(d, c.name)} ${columnType(d, dataset, c)} '$[${i}]'`).join(", ")}) AS v${keys.length ? `
WHERE NOT EXISTS (SELECT 1 FROM ${quote(d, table.name)} AS x WHERE ${keys.join(" AND ")})` : ""}`;
  }
  let i = 0;
  const values = Array.from({ length: rowCount }, () => `(${table.columns.map(() => placeholder(d, ++i)).join(", ")})`).join(",\n");
  return d === "postgres"
    ? `INSERT INTO ${quote(d, table.name)} (${columns}) VALUES\n${values}\nON CONFLICT DO NOTHING`
    : `INSERT IGNORE INTO ${quote(d, table.name)} (${columns}) VALUES\n${values}`;
}

/** The parameters of insertSql for rows of CSV cells in column order. */
export function insertParams(d: Dialect, table: Table, rows: string[][]): unknown[] {
  const values = rows.map((row) => table.columns.map((c, j) => toDbValue(d, c, row[j])));
  return d === "sqlserver" ? [JSON.stringify(values)] : values.flat();
}

/** The first `rows` rows of a query that starts with SELECT. */
export const limited = (d: Dialect, select: string, rows: number) =>
  d === "sqlserver" ? select.replace(/^SELECT /, `SELECT TOP (${rows}) `) : `${select} LIMIT ${rows}`;

/** Turns values read back from any database into the same text as the CSV, for comparison. */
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
    case "json":
      return canonicalJson(value);
    case "xml":
      // SQL Server's XML type drops the declaration and spaces between tags, and writes <a></a> as <a/>.
      return text.replace(/^<\?xml[^>]*\?>/, "").replace(/>\s+</g, "><").replace(/<([\w.:-]+)([^<>]*)><\/\1>/g, "<$1$2/>").trim();
    default:
      return text;
  }
}

/** JSON with sorted keys and no spaces, as JSONB and MySQL JSON reorder keys. */
function canonicalJson(value: unknown): string {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return value;
    }
  }
  const sort = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])])) : v;
  return JSON.stringify(sort(parsed));
}
