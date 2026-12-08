import type { AskLlm } from "./llm.js";
import { datasetSchema, findSchemaProblems, type Dataset } from "./schema.js";

const ATTEMPTS = 4;

const SYSTEM = `You are a data architect. Turn the request into a detailed relational schema for synthetic data.
- Use snake_case names. Give every column a precise type and description.
- Constrain every non-key column: allowedValues for categories (status, plan, currency, country...), min and max for numbers and dates, pattern for formatted strings (email, phone, code). Use null only where a constraint makes no sense, such as names and free text.
- Every table has exactly one primary key (integer, uuid or string). No composite keys.
- Model relations with foreign keys: set "references" to the parent table and use the parent's key type. One-to-one = unique foreign key. Many-to-many = junction table with its own id.
- Keys, uuids and unique integers are filled by code: do not give keys or uuids a pattern, allowedValues, min or max.
- "unique" works only on string, integer and uuid columns. A pattern on a unique column must allow far more values than there are rows.
- Dates are YYYY-MM-DD and datetimes are YYYY-MM-DDTHH:MM:SSZ.
- Rows: the requested count applies to the main table unless the user gives counts per table; pick sensible counts for the others. Default to 100.
- "rules" may only relate columns within one row and must not involve keys.`;

/** Creates the dataset schema, or updates `current` when making a new version. */
export async function research(ask: AskLlm, request: string, current?: Dataset): Promise<Dataset> {
  const base = current
    ? `Current schema:\n${JSON.stringify(current)}\n\nReturn the full schema with this change applied, keeping everything else:\n${request}`
    : `Request:\n${request}`;

  let feedback = "";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const dataset = await ask(datasetSchema, SYSTEM, base + feedback);
      const problems = findSchemaProblems(dataset);
      if (problems.length === 0) return dataset;
      feedback = `\n\nYour previous schema:\n${JSON.stringify(dataset)}\n\nFix these problems:\n${problems.join("\n")}`;
    } catch (error) {
      feedback = `\n\nYour previous reply was invalid: ${String(error).slice(0, 1000)}`;
    }
  }
  throw new Error(`Research agent could not produce a valid schema.${feedback.slice(-1500)}`);
}
