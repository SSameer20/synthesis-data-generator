import type { Intake } from "./intake.js";
import type { AskLlm } from "./llm.js";
import type { Log } from "./log.js";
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
- Rows: the requested count is for the main table unless given per table; choose sensible counts for others. Default 100.`;

/** Creates the dataset schema, or updates `current` when making a new version. */
export async function research(ask: AskLlm, log: Log, intake: Intake, userWords: string, current?: Dataset, design = ""): Promise<Dataset> {
  const listed = intake.tables.filter((t) => t.columns.length > 0);
  const request = [
    intake.request,
    design && `Schema attached or proposed earlier in the chat. Follow it when the request is about it:\n${design}`,
    `User's own words:\n${userWords}`,
    listed.length > 0 && `Required columns:\n${listed.map((t) => `${t.name}: ${t.columns.map((c) => c.name).join(", ")}`).join("\n")}`,
  ].filter(Boolean).join("\n\n");
  const base = current
    ? `Current schema:\n${JSON.stringify(current)}\n\nReturn the full schema with this change applied, keeping everything else:\n${request}`
    : `Request:\n${request}`;

  let feedback = "";
  let reason = "";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const dataset = normalizeDataset(await ask(datasetSchema, SYSTEM, base + feedback));
      const started = Date.now();
      const problems = [...applyRequiredColumns(dataset, intake, current), ...findSchemaProblems(dataset)];
      log("research", problems.length ? "Schema sent back for fixes" : "Schema valid", {
        tool: "check_schema",
        params: { attempt, tables: dataset.tables.map((t) => t.name) },
        durationMs: Date.now() - started,
        problems,
      });
      if (problems.length === 0) return dataset;
      reason = problems.slice(0, 3).join(" ");
      feedback = `\n\nYour previous schema:\n${JSON.stringify(dataset)}\n\nFix these problems:\n${problems.join("\n")}`;
    } catch (error) {
      reason = error instanceof Error ? error.message.slice(0, 300) : String(error); // such as a model server that is down
      feedback = `\n\nYour previous reply was invalid: ${String(error).slice(0, 1000)}`;
    }
  }
  throw new Error(`The schema could not be designed: ${reason} Try again, or describe the tables in other words.`);
}
