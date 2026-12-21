import * as z from "zod";
import { matchesPattern } from "./pattern.js";
import { findTemplateProblem, renderTemplate } from "./template.js";

// Names become file names and CSV headers. Upper case is allowed to keep names the user gave.
const name = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,62}$/);

// Nullable, not optional: the model must decide on each constraint instead of skipping it.
const columnSchema = z.object({
  name,
  type: z.enum(["string", "integer", "decimal", "boolean", "date", "datetime", "uuid", "json", "xml"]).describe("json and xml: a small document stored as text, such as settings, a payload or a message"),
  description: z.string(),
  primaryKey: z.boolean(),
  nullable: z.boolean(),
  unique: z.boolean(),
  references: name.nullable().describe("Foreign key: parent table"),
  allowedValues: z.array(z.string()).nullable(),
  template: z.string().nullable().describe("How code builds a string"),
  pattern: z.string().nullable().describe("JavaScript regex for the whole value"),
  min: z.string().nullable().describe("Number or ISO date"),
  max: z.string().nullable().describe("Number or ISO date"),
  notBefore: name.nullable().describe("Earlier column of the same type that this value must be >= to"),
});

const tableSchema = z.object({
  name,
  description: z.string(),
  rows: z.number().int().positive(),
  columns: z.array(columnSchema).min(1),
});

export const datasetSchema = z.object({
  tables: z.array(tableSchema).min(1),
});

export type Column = z.infer<typeof columnSchema>;
export type Table = z.infer<typeof tableSchema>;
export type Dataset = z.infer<typeof datasetSchema>;

const isKey = (c: Column) => c.primaryKey || !!c.references || c.type === "uuid";
/** Documents stored as text: JSON and XML columns. */
export const isDocument = (c: Pick<Column, "type">) => c.type === "json" || c.type === "xml";
const isRanged = (c: Column) => ["integer", "decimal", "date", "datetime"].includes(c.type);

/** Free text that only the LLM can write. Everything else is filled by code. */
export function isFreeText(c: Column): boolean {
  return (c.type === "string" && !isKey(c) && !c.allowedValues && !c.template) || (isDocument(c) && !isKey(c));
}

/** Columns that must make sense next to the free text, such as a rating next to its review. */
export function isTextContext(c: Column): boolean {
  if (isKey(c) || c.unique || c.notBefore) return false;
  return !!c.allowedValues || c.type === "integer" || c.type === "decimal";
}

export function getTable(dataset: Dataset, tableName: string): Table {
  const table = dataset.tables.find((t) => t.name === tableName);
  if (!table) throw new Error(`Unknown table ${tableName}`);
  return table;
}

/**
 * Drops settings that have no effect and repairs the ones with a single sensible fix. Small models repeat
 * such mistakes however often they are sent back.
 */
export function normalizeDataset(dataset: Dataset): Dataset {
  const repair = (table: Table, c: Column): Column => {
    const parent = c.references && !c.primaryKey ? dataset.tables.find((t) => t.name === c.references) : undefined;
    if (parent) {
      const key = parent.columns.find((p) => p.primaryKey);
      return {
        ...c,
        type: key?.type ?? c.type,
        // 5,000 transactions of 500 accounts: the rows asked for say it is not one-to-one.
        unique: c.unique && parent !== table && table.rows <= parent.rows,
      };
    }
    if (c.primaryKey || !c.unique || c.type === "uuid") return c;
    const canBeUnique = (c.type === "string" || c.type === "integer") && !c.allowedValues?.length;
    const tooNarrow = canBeUnique && c.type === "integer" && c.max && Number(c.min || 1) + table.rows - 1 > Number(c.max);
    return { ...c, unique: canBeUnique, max: tooNarrow ? null : c.max };
  };
  const normalizeColumn = (c: Column): Column => {
    const key = isKey(c);
    const allowedValues = key || c.type === "boolean" || isDocument(c) || !c.allowedValues?.length ? null : c.allowedValues;
    const text = c.type === "string" && !key && !allowedValues;
    const ranged = isRanged(c) && !key && !allowedValues;
    return {
      ...c,
      unique: c.unique && !isDocument(c),
      nullable: c.nullable && !c.primaryKey,
      references: c.references || null,
      allowedValues,
      template: (text && c.template) || null,
      pattern: (text && c.pattern) || null,
      min: (ranged && c.min) || null,
      max: (ranged && c.max) || null,
      notBefore: (ranged && !(c.type === "integer" && c.unique) && c.notBefore) || null,
    };
  };
  return { tables: dataset.tables.map((t) => ({ ...t, columns: t.columns.map((c) => normalizeColumn(repair(t, c))) })) };
}

/** Checks what zod cannot: relations and rules the generator is unable to satisfy. */
export function findSchemaProblems(dataset: Dataset): string[] {
  const problems: string[] = [];
  const tables = new Map(dataset.tables.map((t) => [t.name, t]));
  // Ignore case: User.csv and user.csv are the same file on macOS and Windows.
  if (new Set(dataset.tables.map((t) => t.name.toLowerCase())).size !== dataset.tables.length) problems.push("Table names must be unique.");

  for (const table of dataset.tables) {
    if (new Set(table.columns.map((c) => c.name)).size !== table.columns.length) {
      problems.push(`${table.name}: column names must be unique.`);
    }
    if (table.columns.filter((c) => c.primaryKey).length !== 1) {
      problems.push(`${table.name}: needs exactly one primary key column; use a surrogate id instead of a composite key.`);
    }

    for (const [position, c] of table.columns.entries()) {
      const add = (message: string) => problems.push(`${table.name}.${c.name}: ${message}`);

      if (c.primaryKey) {
        if (!["integer", "uuid", "string"].includes(c.type)) add("primary key must be integer, uuid or string.");
        if (c.references) add("primary key cannot also be a foreign key; use a surrogate id plus a unique foreign key.");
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
      if (isKey(c)) continue;

      if (c.unique && ((c.type !== "string" && c.type !== "integer") || c.allowedValues)) {
        add("unique only works on integers, uuids and strings without allowedValues.");
      }
      for (const value of c.allowedValues ?? []) {
        const problem = checkCell(c, value);
        if (problem) add(`allowed value "${value}" ${problem}.`);
      }
      if (c.template) {
        const problem = findTemplateProblem(c.template, c.unique);
        if (problem) add(problem);
        else {
          // Also catches patterns that no real value can match, such as double-escaped ones.
          // The last row too: {seq} has more than 6 digits from row 1,000,000 on.
          const samples = [...Array(10).keys(), table.rows - 1].map((i) => renderTemplate(c.template!, i, new Map()));
          const bad = samples.find((value) => checkCell(c, value));
          if (bad !== undefined) add(`template value "${bad}" ${checkCell(c, bad)}. Fix the template or the pattern (check regex escaping).`);
        }
      } else if (c.pattern) add("pattern needs a template that produces matching values.");

      if (!isRanged(c) || c.allowedValues) continue;
      const { min, max } = getRange(c);
      if (Number.isNaN(min) || Number.isNaN(max)) add(`min/max is not a valid ${c.type}.`);
      if (min > max) add("min is greater than max.");
      if (c.type === "integer" && c.unique && c.max && min + table.rows - 1 > max) add("min/max range is too small for the row count.");
      if (c.notBefore) {
        const other = table.columns.slice(0, position).find((o) => o.name === c.notBefore);
        if (!other || other.type !== c.type || isKey(other) || other.allowedValues || other.unique) {
          add("notBefore must name an earlier min/max column of the same type.");
        } else if (getRange(other).max > max) add(`max must be at least the max of ${other.name}.`);
      }
    }
  }
  return problems;
}

/** Numeric bounds of a number or date column (dates as timestamps), with defaults. */
export function getRange(c: Column): { min: number; max: number } {
  if (c.type === "date" || c.type === "datetime") {
    const day = 86_400_000;
    const today = Math.floor(Date.now() / day) * day;
    const max = c.max ? Date.parse(c.max) : Math.max(today, c.min ? Date.parse(c.min) + 365 * day : 0);
    return { min: c.min ? Date.parse(c.min) : max - 3 * 365 * day, max };
  }
  const min = c.min ? Number(c.min) : Math.min(1, c.max ? Number(c.max) : 1);
  return { min, max: c.max ? Number(c.max) : min + 999 };
}

const FORMATS: Partial<Record<Column["type"], RegExp>> = {
  integer: /^-?\d+$/,
  decimal: /^-?\d+(\.\d+)?$/,
  date: /^\d{4}-\d{2}-\d{2}$/,
  datetime: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/,
};

/** Returns why a value breaks the column rules, or null when it is valid. */
export function checkCell(c: Column, value: string): string | null {
  if (value === "") return c.nullable ? null : "must not be empty";
  const format = FORMATS[c.type];
  if (format && !format.test(value)) return `is not a valid ${c.type}`;
  if (c.type === "json" && !isJsonDocument(value)) return "is not a JSON object or array";
  if (c.type === "xml" && !isXmlElement(value)) return "is not one well-formed XML element";
  if (c.allowedValues && !c.allowedValues.includes(value)) return "is not an allowed value";
  if (!c.allowedValues && (c.type === "integer" || c.type === "decimal")) {
    const { min, max } = getRange(c);
    if (Number(value) < min || Number(value) > max) return `is not between ${min} and ${max}`;
  }
  if (c.pattern && !matchesPattern(c.pattern, value)) return `does not match ${c.pattern}`;
  return null;
}

function isJsonDocument(value: string): boolean {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null;
  } catch {
    return false;
  }
}

/** One root element whose tags open and close in order. Enough to catch cut-off or plain-text values. */
export function isXmlElement(value: string): boolean {
  const text = value.trim().replace(/^<\?xml[^>]*\?>\s*/, "");
  if (!text.startsWith("<")) return false;
  const open: string[] = [];
  let roots = 0;
  for (const [tag, closing, name, selfClosing] of text.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, "").matchAll(/<(\/?)([A-Za-z_][\w.:-]*)[^<>]*?(\/?)>/g)) {
    if (tag && !open.length && !closing) roots++;
    if (closing) {
      if (open.pop() !== name) return false;
    } else if (!selfClosing) open.push(name);
  }
  return roots === 1 && open.length === 0 && text.endsWith(">");
}
