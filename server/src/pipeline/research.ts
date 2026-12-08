import type { AskLlm } from "./llm.js";
import { datasetSchema, findSchemaProblems, normalizeDataset, type Dataset } from "./schema.js";
import { TEMPLATE_HELP } from "./template.js";

const ATTEMPTS = 4;

const SYSTEM = `You are a data architect. Turn the request into a relational schema for synthetic data. Code fills most cells from your constraints.
- snake_case names. Descriptions: at most 8 words. Only useful columns.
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
export async function research(ask: AskLlm, request: string, current?: Dataset): Promise<Dataset> {
  const base = current
    ? `Current schema:\n${JSON.stringify(current)}\n\nReturn the full schema with this change applied, keeping everything else:\n${request}`
    : `Request:\n${request}`;

  let feedback = "";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const dataset = normalizeDataset(await ask(datasetSchema, SYSTEM, base + feedback));
      const problems = findSchemaProblems(dataset);
      if (problems.length === 0) return dataset;
      feedback = `\n\nYour previous schema:\n${JSON.stringify(dataset)}\n\nFix these problems:\n${problems.join("\n")}`;
    } catch (error) {
      feedback = `\n\nYour previous reply was invalid: ${String(error).slice(0, 1000)}`;
    }
  }
  throw new Error(`Research agent could not produce a valid schema.${feedback.slice(-1500)}`);
}
