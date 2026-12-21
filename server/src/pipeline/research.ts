import * as z from "zod";
import { isLocalModel } from "../settings.js";
import type { Intake } from "./intake.js";
import type { AskLlm } from "./llm.js";
import type { Log } from "./log.js";
import { repairDataset } from "./repair.js";
import { applyRequiredColumns } from "./required.js";
import { datasetSchema, findSchemaProblems, normalizeDataset, type Dataset } from "./schema.js";
import { TEMPLATE_HELP } from "./template.js";

const ATTEMPTS = 4;

const SYSTEM = `You are a data architect. Turn the request into a relational schema for synthetic data. Code fills most cells from your constraints.
- snake_case names, except names the user gave: copy those exactly. Descriptions: at most 8 words.
- If the user listed columns for a table, use all of them and add only missing keys. Otherwise choose useful columns.
- Each table has one primary key (integer, uuid or string). No composite keys.
- Foreign key: "references" = parent table, same type as its key. One-to-one = unique foreign key. Many-to-many = junction table with its own id.
- Keys, uuids, booleans: leave all constraints null.
- Numbers and dates: set a realistic, typical min and max (a SaaS price is 5 to 300, not 0 to 10000). Dates YYYY-MM-DD, datetimes YYYY-MM-DDTHH:MM:SSZ. For a value that must follow another (end after start), set notBefore and a max no lower than the other's.
- Category strings: allowedValues, most common first.
- People, contact, address, company and code strings: template, plus pattern if the format is strict. Placeholders: ${TEMPLATE_HELP}. Placeholders repeat within a row, so name and email match. Unique templates need {seq}, e.g. {first_name:lower}.{last_name:lower}{seq}@example.com.
- template null = free text written by an LLM. Always use null for names of things (products, courses, titles) and prose (reviews); never build those from placeholders. Skip prose that is not central to its table, but a review or comment table needs its text.
- unique works only on integers, uuids and strings without allowedValues.
- Use type json or xml when the user asks for JSON or XML data, or for a column that holds a document (settings, metadata, payload, event body). Leave its constraints null; the LLM writes it.
- Rows: the requested count is for the main table unless given per table; choose sensible counts for others. Default 100.`;

/** A change names only what it touches. Writing the whole schema again takes a local model minutes. */
const changeSchema = z.object({
  tables: z.array(datasetSchema.shape.tables.element).describe("Only new and changed tables, each with all its columns"),
  removed: z.array(z.string()).describe('Dropped or renamed parts, by their old name: "table" or "table.column"'),
});

const lower = (names: string[]) => new Set(names.map((n) => n.toLowerCase()));

/** The current schema with a change applied. Tables the change leaves out stay as they are. */
export function applyChange(current: Dataset, change: z.infer<typeof changeSchema>, removedNames: string[]): Dataset {
  const removed = lower(removedNames);
  const changed = new Map(change.tables.map((t) => [t.name.toLowerCase(), t]));
  const kept = current.tables.flatMap((t) => {
    const next = changed.get(t.name.toLowerCase());
    changed.delete(t.name.toLowerCase());
    if (next) return [next];
    if (removed.has(t.name.toLowerCase())) return [];
    // Links to a dropped table go with it.
    const columns = t.columns.filter((c) => !removed.has(`${t.name}.${c.name}`.toLowerCase()) && !(c.references && removed.has(c.references.toLowerCase()) && !c.primaryKey));
    return [columns.length === t.columns.length ? t : { ...t, columns }];
  });
  return { tables: [...kept, ...changed.values()] };
}

/** Without the null, false and empty fields, which say nothing. */
const shortJson = (value: unknown) => JSON.stringify(value, (_key, v) => (v === null || v === false || v === "" ? undefined : v));

/**
 * Creates the dataset schema, or updates `current` when making a new version. `trustChange`: no intake listed what
 * the user wants gone, so the change itself says it; the user then reviews the result.
 */
export async function research(ask: AskLlm, log: Log, intake: Intake, userWords: string, current?: Dataset, design = "", trustChange = false): Promise<Dataset> {
  const listed = intake.tables.filter((t) => t.columns.length > 0);
  const request = [
    intake.request,
    design && `Schema attached or proposed earlier in the chat. Follow it when the request is about it:\n${design}`,
    `User's own words:\n${userWords}`,
    listed.length > 0 && `Required columns:\n${listed.map((t) => `${t.name}: ${t.columns.map((c) => c.name).join(", ")}`).join("\n")}`,
  ].filter(Boolean).join("\n\n");
  const base = current
    ? `Current schema (null and false fields left out):\n${shortJson(current)}\n\nApply this change. Return only the tables that are new or change, each complete; the others stay as they are. A renamed table is a new one plus its old name in removed; tables that reference it change too:\n${request}`
    : `Request:\n${request}`;

  const system = isLocalModel() ? `${SYSTEM}\n- Leave descriptions out, except for free text whose name does not say what it holds.` : SYSTEM;
  let feedback = "";
  let reason = "";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      let wanted = intake;
      let designed: Dataset;
      if (current) {
        const change = await ask(changeSchema, system, base + feedback);
        if (trustChange) wanted = { ...intake, removed: [...intake.removed, ...change.removed] };
        designed = applyChange(current, change, wanted.removed);
      } else designed = await ask(datasetSchema, system, base + feedback);
      let dataset = normalizeDataset(designed);
      const started = Date.now();
      const check = () => [...applyRequiredColumns(dataset, wanted, current), ...findSchemaProblems(dataset)];
      let problems = check();
      if (problems.length && (attempt > 1 || isLocalModel())) {
        log("research", "Schema repaired", { tool: "repair_schema", params: { attempt }, problems });
        dataset = repairDataset(dataset);
        problems = check();
      }
      log("research", problems.length ? "Schema sent back for fixes" : "Schema valid", {
        tool: "check_schema",
        params: { attempt, tables: dataset.tables.map((t) => t.name) },
        durationMs: Date.now() - started,
        problems,
      });
      if (problems.length === 0) return dataset;
      reason = problems.slice(0, 3).join(" ");
      feedback = `\n\nYour previous schema:\n${shortJson(dataset)}\n\nFix these problems:\n${problems.join("\n")}`;
    } catch (error) {
      reason = error instanceof Error ? error.message.slice(0, 300) : String(error); // such as a model server that is down
      feedback = `\n\nYour previous reply was invalid: ${String(error).slice(0, 1000)}`;
    }
  }
  throw new Error(`The schema could not be designed: ${reason} Try again, or describe the tables in other words.`);
}
