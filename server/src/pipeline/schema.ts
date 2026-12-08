import * as z from "zod";
import { matchesPattern } from "./pattern.js";

// Names become file names and CSV headers, so keep them strictly snake_case.
const name = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);

// Nullable, not optional: the model must decide on each constraint instead of skipping it.
const columnSchema = z.object({
  name,
  type: z.enum(["string", "integer", "decimal", "boolean", "date", "datetime", "uuid"]),
  description: z.string().describe("Meaning of the column and what realistic values look like"),
  primaryKey: z.boolean(),
  nullable: z.boolean(),
  unique: z.boolean(),
  references: name.nullable().describe("Foreign key: name of the table whose primary key this points to"),
  allowedValues: z.array(z.string()).nullable().describe("Closed list of allowed values"),
  pattern: z.string().nullable().describe("JavaScript regex the whole value must match"),
  example: z.string().describe("One realistic value that satisfies every constraint of this column"),
  min: z.string().nullable().describe("Inclusive minimum: a number, or an ISO date for date/datetime"),
  max: z.string().nullable().describe("Inclusive maximum: a number, or an ISO date for date/datetime"),
});

const tableSchema = z.object({
  name,
  description: z.string(),
  rows: z.number().int().positive().describe("Approximate number of rows to generate"),
  rules: z.array(z.string()).describe("Rules between columns of the same row, e.g. end_date is after start_date"),
  columns: z.array(columnSchema).min(1),
});

export const datasetSchema = z.object({
  description: z.string(),
  tables: z.array(tableSchema).min(1),
});

export type Column = z.infer<typeof columnSchema>;
export type Table = z.infer<typeof tableSchema>;
export type Dataset = z.infer<typeof datasetSchema>;

/** Columns filled by code rather than the LLM: keys, uuids and unique integers. */
export function isCodeGenerated(c: Column): boolean {
  return c.primaryKey || !!c.references || c.type === "uuid" || (c.type === "integer" && c.unique);
}

export function getTable(dataset: Dataset, tableName: string): Table {
  const table = dataset.tables.find((t) => t.name === tableName);
  if (!table) throw new Error(`Unknown table ${tableName}`);
  return table;
}

/** Checks what zod cannot: relations and rules the generator is unable to satisfy. */
export function findSchemaProblems(dataset: Dataset): string[] {
  const problems: string[] = [];
  const tables = new Map(dataset.tables.map((t) => [t.name, t]));
  if (tables.size !== dataset.tables.length) problems.push("Table names must be unique.");

  for (const table of dataset.tables) {
    if (new Set(table.columns.map((c) => c.name)).size !== table.columns.length) {
      problems.push(`${table.name}: column names must be unique.`);
    }
    if (table.columns.filter((c) => c.primaryKey).length !== 1) {
      problems.push(`${table.name}: needs exactly one primary key column; use a surrogate id instead of a composite key.`);
    }

    for (const c of table.columns) {
      const add = (message: string) => problems.push(`${table.name}.${c.name}: ${message}`);

      if (c.primaryKey) {
        if (!["integer", "uuid", "string"].includes(c.type)) add("primary key must be integer, uuid or string.");
        if (c.references) add("primary key cannot also be a foreign key; use a surrogate id plus a unique foreign key.");
        if (c.nullable) add("primary key cannot be nullable.");
      }
      if (c.references) {
        const parent = tables.get(c.references);
        const parentKey = parent?.columns.find((p) => p.primaryKey);
        if (!parent) add(`references unknown table ${c.references}.`);
        else if (parentKey && parentKey.type !== c.type) add(`type must match ${parent.name}.${parentKey.name} (${parentKey.type}).`);
        if (parent && c.unique && (parent === table || table.rows > parent.rows)) {
          add("unique foreign key needs a different parent table with at least as many rows.");
        }
      }
      if (c.primaryKey || c.references || c.type === "uuid") {
        if (c.pattern || c.allowedValues?.length || c.min || c.max) {
          add("keys and uuids are assigned by code; remove pattern, allowedValues, min and max.");
        }
        continue;
      }
      if (c.unique) {
        if (c.type !== "string" && c.type !== "integer") add("unique is only supported on string, integer and uuid.");
        if (c.allowedValues?.length) add("unique cannot be combined with allowedValues.");
        if (c.type === "integer") {
          if (c.pattern) add("unique integer cannot have a pattern.");
          if (c.max && Number(c.min ?? 1) + table.rows - 1 > Number(c.max)) add("min/max range is too small for the row count.");
        }
      }
      if (c.pattern) {
        try {
          new RegExp(c.pattern);
        } catch {
          add("pattern is not a valid JavaScript regex.");
        }
      }
      // Catches patterns no real value can match, such as double-escaped ones.
      const exampleProblem = checkCell(c, c.example);
      if (exampleProblem) add(`example "${c.example}" ${exampleProblem}. Fix the example or the constraint (check regex escaping).`);
      for (const bound of [c.min, c.max]) {
        if (bound && Number.isNaN(toComparable(c, bound))) add(`min/max "${bound}" is not valid for type ${c.type}.`);
      }
      if (c.min && c.max && toComparable(c, c.min) > toComparable(c, c.max)) add("min is greater than max.");
      for (const value of c.allowedValues ?? []) {
        const problem = checkCell({ ...c, allowedValues: null, pattern: null }, value);
        if (problem) add(`allowed value "${value}" ${problem}`);
      }
    }
  }
  return problems;
}

function toComparable(c: Column, value: string): number {
  if (c.type === "integer" || c.type === "decimal") return Number(value);
  if (c.type === "date" || c.type === "datetime") return Date.parse(value);
  return NaN;
}

const FORMATS: Partial<Record<Column["type"], RegExp>> = {
  integer: /^-?\d+$/,
  decimal: /^-?\d+(\.\d+)?$/,
  boolean: /^(true|false)$/,
  date: /^\d{4}-\d{2}-\d{2}$/,
  datetime: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/,
};

/** Returns why a value breaks the column rules, or null when it is valid. */
export function checkCell(c: Column, value: string): string | null {
  if (value === "") return c.nullable ? null : "must not be empty";
  const format = FORMATS[c.type];
  if (format && !format.test(value)) return `is not a valid ${c.type}`;
  if (c.type === "date" || c.type === "datetime") {
    // Date.parse rolls 2024-02-31 over to March, so compare the day back.
    const time = Date.parse(value);
    if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value.slice(0, 10)) return `is not a real ${c.type}`;
  }
  if (c.allowedValues?.length && !c.allowedValues.includes(value)) return "is not an allowed value";
  if (c.min && toComparable(c, value) < toComparable(c, c.min)) return `is below ${c.min}`;
  if (c.max && toComparable(c, value) > toComparable(c, c.max)) return `is above ${c.max}`;
  if (c.pattern && !matchesPattern(c.pattern, value)) return `does not match ${c.pattern}`;
  return null;
}
