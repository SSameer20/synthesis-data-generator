import type { Intake } from "./intake.js";
import type { Dataset } from "./schema.js";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Makes sure no column the user gave, or already had, is lost. Sets nullable from the
 * user's optional flag and returns a problem for each missing column.
 */
export function applyRequiredColumns(dataset: Dataset, wanted: Intake, current?: Dataset): string[] {
  const problems: string[] = [];
  const isRemoved = (name: string) => wanted.removed.some((r) => same(r, name));
  const findTable = (name: string) => dataset.tables.find((t) => same(t.name, name));

  for (const { name, columns } of wanted.tables) {
    if (columns.length === 0) continue;
    const table = findTable(name);
    if (!table) {
      problems.push(`Table "${name}" is required with columns: ${columns.map((c) => c.name).join(", ")}.`);
      continue;
    }
    for (const { name: columnName, optional } of columns) {
      const column = table.columns.find((c) => same(c.name, columnName));
      if (!column) problems.push(`${name}: the user's column "${columnName}" is missing.`);
      // Foreign keys keep the schema's choice: a top-level row may have no parent.
      else if (!column.primaryKey && (optional || !column.references)) column.nullable = optional;
    }
  }

  for (const table of current?.tables ?? []) {
    if (isRemoved(table.name)) continue;
    for (const column of table.columns) {
      if (isRemoved(`${table.name}.${column.name}`) || (column.references && isRemoved(column.references))) continue;
      if (!findTable(table.name)?.columns.some((c) => same(c.name, column.name))) {
        problems.push(`Existing column ${table.name}.${column.name} must be kept.`);
      }
    }
  }
  return problems;
}
