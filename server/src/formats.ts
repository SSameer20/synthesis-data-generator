import { getCsvIndex, parseCsv, readChunks } from "./pipeline/csv.js";
import { isXmlElement, type Column, type Dataset, type Table } from "./pipeline/schema.js";
import type { Dialect } from "./etl/database.js";
import { batchRows, createTableSql, foreignKeys, quote, toDbValue } from "./etl/dialect.js";

/** Download formats. CSV is the stored file; the others are converted while streaming. */
export const FORMATS = ["csv", "tsv", "json", "jsonl", "xml", "sql"] as const;
export type Format = (typeof FORMATS)[number];
export const isFormat = (value: unknown): value is Format => FORMATS.includes(value as Format);
export const SQL_DIALECTS: Dialect[] = ["postgres", "mysql", "sqlserver"];

/** A cell as a JSON value: numbers and booleans typed, JSON columns embedded, empty cells null. */
function jsonValue(c: Column, raw: string): unknown {
  if (raw === "") return null;
  switch (c.type) {
    case "integer":
    case "decimal": {
      const n = Number(raw);
      return Number.isFinite(n) ? n : raw;
    }
    case "boolean":
      return /^(true|t|yes|y|1)$/i.test(raw);
    case "json":
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
    default:
      return raw;
  }
}

const escapeXml = (text: string) => text.replace(/[<>&'"]/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[ch]!);
const escapeTsv = (text: string) => text.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\r/g, "\\r").replace(/\n/g, "\\n");

/** A SQL literal for one cell. */
function sqlLiteral(d: Dialect, c: Column, raw: string): string {
  const value = toDbValue(d, c, raw);
  if (value === null) return "NULL";
  if (c.type === "boolean") return d === "postgres" ? (value ? "TRUE" : "FALSE") : value ? "1" : "0";
  if ((c.type === "integer" || c.type === "decimal") && Number.isFinite(Number(value))) return String(value);
  const text = String(value).replaceAll("'", "''");
  return d === "sqlserver" ? `N'${text}'` : d === "mysql" ? `'${text.replaceAll("\\", "\\\\")}'` : `'${text}'`;
}

async function* rowsOf(file: string): AsyncGenerator<string[][]> {
  for await (const text of readChunks(await getCsvIndex(file))) yield parseCsv(text);
}

/** One table's CSV file in another format, piece by piece, so memory does not grow with the file. */
export async function* convertTable(file: string, dataset: Dataset, table: Table, format: Exclude<Format, "csv">, dialect: Dialect = "postgres"): AsyncGenerator<string> {
  const { columns } = table;
  const toObject = (row: string[]) => Object.fromEntries(columns.map((c, i) => [c.name, jsonValue(c, row[i] ?? "")]));
  if (format === "tsv") {
    yield columns.map((c) => c.name).join("\t") + "\n";
    for await (const rows of rowsOf(file)) yield rows.map((r) => r.map(escapeTsv).join("\t") + "\n").join("");
  } else if (format === "jsonl") {
    for await (const rows of rowsOf(file)) yield rows.map((r) => JSON.stringify(toObject(r)) + "\n").join("");
  } else if (format === "json") {
    let first = true;
    yield "[\n";
    for await (const rows of rowsOf(file)) {
      const text = rows.map((r) => `  ${JSON.stringify(toObject(r))}`).join(",\n");
      if (!text) continue;
      yield (first ? "" : ",\n") + text;
      first = false;
    }
    yield "\n]\n";
  } else if (format === "xml") {
    yield `<?xml version="1.0" encoding="UTF-8"?>\n<${table.name}>\n`;
    for await (const rows of rowsOf(file)) {
      yield rows
        .map((r) => {
          const cells = columns.map((c, i) => {
            const raw = r[i] ?? "";
            if (raw === "") return `<${c.name} nil="true"/>`;
            // XML columns are embedded as elements; everything else is escaped text.
            const body = c.type === "xml" && isXmlElement(raw) ? raw.replace(/^<\?xml[^>]*\?>\s*/, "") : escapeXml(raw);
            return `<${c.name}>${body}</${c.name}>`;
          });
          return `  <row>${cells.join("")}</row>\n`;
        })
        .join("");
    }
    yield `</${table.name}>\n`;
  } else {
    const head = `INSERT INTO ${quote(dialect, table.name)} (${columns.map((c) => quote(dialect, c.name)).join(", ")}) VALUES\n`;
    const size = Math.min(batchRows(table), dialect === "sqlserver" ? 1000 : Infinity); // SQL Server takes at most 1,000 rows per VALUES
    let pending: string[] = [];
    const flush = () => {
      const text = `${head}${pending.join(",\n")};\n`;
      pending = [];
      return text;
    };
    for await (const rows of rowsOf(file)) {
      let out = "";
      for (const r of rows) {
        pending.push(`(${columns.map((c, i) => sqlLiteral(dialect, c, r[i] ?? "")).join(", ")})`);
        if (pending.length >= size) out += flush();
      }
      if (out) yield out;
    }
    if (pending.length) yield flush();
  }
}

/** CREATE TABLE for every table (run first) and foreign keys (run after the table files). */
export function schemaSql(dataset: Dataset, dialect: Dialect): { tables: string; keys: string } {
  const join = (statements: string[]) => (statements.length ? statements.join(dialect === "sqlserver" ? ";\nGO\n" : ";\n") + ";\n" : "");
  return { tables: join(dataset.tables.map((t) => createTableSql(dialect, dataset, t))), keys: join(foreignKeys(dialect, dataset).map((k) => k.sql)) };
}
