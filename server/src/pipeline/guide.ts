import * as z from "zod";
import type { Question } from "./intake.js";
import { datasetSchema, findSchemaProblems, type Dataset } from "./schema.js";

// A guided chat: schema -> "is it OK?" -> 5 sample rows -> "are they OK?" -> "how many rows?" -> data.
// Code decides every step; the model only designs the schema and applies the changes the user asks for.

export const SAMPLE_ROWS = 5;
/** Tables such as plans or categories do not grow with the rest. */
const FIXED_TABLE_ROWS = 20;

const stageSchema = z.enum(["schema", "sample", "rows"]);

export const guideSchema = z.object({
  /** What the user was asked to confirm. */
  stage: stageSchema,
  /** The schema under review, with the planned row counts. Null until the first one is designed. */
  draft: datasetSchema.nullable(),
});

export type Guide = z.infer<typeof guideSchema>;
export type GuideStage = z.infer<typeof stageSchema>;

const YES = { schema: "Yes, looks good", sample: "Yes, looks good" };
const NO = "No, change something";

export const totalRows = (dataset: Dataset) => dataset.tables.reduce((sum, t) => sum + t.rows, 0);

/** The question that ends each step. */
export function stageQuestion(stage: GuideStage, draft: Dataset): Question {
  if (stage === "schema") return { question: "Is this schema OK?", options: [YES.schema, NO] };
  if (stage === "sample") return { question: "Is this sample data OK?", options: [YES.sample, NO] };
  return {
    question: "How many rows do you want in the largest table? The other tables follow in proportion. An exact or approximate number works, or type a count per table.",
    options: [`As planned (${totalRows(draft).toLocaleString("en")} rows in total)`, "1,000 rows", "10,000 rows", "100,000 rows"],
  };
}

export const CHANGE_QUESTION = "What should I update or fix? Describe the change, for example a table or column to add, rename or remove, or values that look wrong.";

const plain = (text: string) => text.toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\b(?:please|thanks|thank you)\b/g, "").replace(/ +/g, " ").trim();
const ACCEPTS = /^(?:(?:yes|yeah|yep|yup|ok|okay|sure|fine|good|great|perfect|correct|right|confirmed?|approved?|continue|proceed|go ahead|go on|next|looks? (?:good|fine|ok|right)|(?:its|it is|this is|all) (?:ok|okay|good|fine|right)|try again|retry|too|all)(?: |$))+$/;
const REFUSES = /^(?:(?:no|nope|nah|not (?:ok|okay|good|right|really)|change something|change it|fix it)(?: |$))+$/;

/** A plain yes or no, or null when the message says more and has to be understood. */
export function readAnswer(text: string): "yes" | "no" | null {
  const answer = plain(text);
  if (/^decide for me( and use sensible defaults)?$/.test(answer)) return "yes";
  return ACCEPTS.test(answer) ? "yes" : REFUSES.test(answer) ? "no" : null;
}

const UNITS: Record<string, number> = { k: 1e3, thousand: 1e3, lakh: 1e5, m: 1e6, mn: 1e6, million: 1e6 };
const ABOUT = "(?:exactly|about|around|approx(?:imately)?\\.?|roughly|nearly|almost|circa|up to|~|≈)";
const COUNT = new RegExp(`^(?:(?:i (?:want|need)|give me|generate|create|make|yes|ok|just|please|${ABOUT})[\\s,]*)*(\\d[\\d,]*(?:\\.\\d+)?)\\s*(k|thousand|lakh|mn?|million)?\\s*\\+?\\s*(?:rows?|records?)?(?:\\s+(?:please|exactly|approx(?:imately)?|or so|in the largest table))*\\s*[.!]?$`, "i");

/** "As planned", or one number such as "about 10k rows". Null when the message says more, such as a count per table. */
export function readRowCount(text: string): "planned" | number | null {
  if (/^as planned\b/i.test(text.trim()) || readAnswer(text) === "yes") return "planned";
  const match = COUNT.exec(text.trim());
  if (!match) return null;
  return Math.round(Number(match[1].replaceAll(",", "")) * (UNITS[match[2]?.toLowerCase()] ?? 1));
}

/** Gives the largest table `rows` rows and the others their share. Order by size stays, so one-to-one relations still fit. */
export function scaleRows(dataset: Dataset, rows: number): Dataset {
  const factor = rows / Math.max(...dataset.tables.map((t) => t.rows));
  const largest = Math.max(...dataset.tables.map((t) => t.rows));
  return fitRanges({
    tables: dataset.tables.map((t) => ({ ...t, rows: factor > 1 && t.rows <= FIXED_TABLE_ROWS && t.rows < largest ? t.rows : Math.max(1, Math.round(t.rows * factor)) })),
  });
}

/** Unique numbers need a range as long as the table; the upper end gives way. */
function fitRanges(dataset: Dataset): Dataset {
  return {
    tables: dataset.tables.map((t) => ({
      ...t,
      columns: t.columns.map((c) => (c.type === "integer" && c.unique && c.max && Number(c.min ?? 1) + t.rows - 1 > Number(c.max) ? { ...c, max: null } : c)),
    })),
  };
}

export const sampleOf = (draft: Dataset): Dataset => fitRanges({ tables: draft.tables.map((t) => ({ ...t, rows: SAMPLE_ROWS })) });

const design = (dataset: Dataset) => JSON.stringify(dataset.tables.map((t) => [t.name, t.columns.map((c) => [c.name, c.type, c.primaryKey, c.references])]));
/** Same tables, columns, types and keys. Row counts and value rules may differ. */
export const isSameDesign = (a: Dataset, b: Dataset) => design(a) === design(b);

/** The approved draft with the row counts of `counted`, or null when they do not fit its relations. */
export function withRowsOf(draft: Dataset, counted: Dataset): Dataset | null {
  const result = fitRanges({ tables: draft.tables.map((t) => ({ ...t, rows: counted.tables.find((c) => c.name === t.name)?.rows ?? t.rows })) });
  return findSchemaProblems(result).length ? null : result;
}
