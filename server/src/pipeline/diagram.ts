import type { Dataset } from "./schema.js";

/** Mermaid diagram of the tables, their columns and how they are linked. */
export function schemaDiagram({ tables }: Dataset): string {
  const lines = ["erDiagram"];
  for (const table of tables) {
    lines.push(`  "${table.name}" {`);
    for (const c of table.columns) {
      const keys = [c.primaryKey && "PK", c.references && "FK", c.unique && !c.primaryKey && "UK"].filter(Boolean).join(", ");
      lines.push(`    ${c.type} ${c.name}${keys && ` ${keys}`}`);
    }
    lines.push("  }");
  }
  for (const table of tables) {
    for (const c of table.columns) {
      if (c.references) lines.push(`  "${c.references}" ${c.nullable ? "|o" : "||"}--${c.unique ? "o|" : "o{"} "${table.name}" : "${c.name}"`);
    }
  }
  return lines.join("\n");
}
