import { assess, estimateRows, providerById, type CapacityCheck } from "../capacity/index.js";
import { sampleRows } from "../pipeline/csv.js";
import type { Db } from "./database.js";
import type { Source } from "./source.js";
import type { SchemaPlan } from "./sql-agent.js";

export type { CapacityCheck } from "../capacity/index.js";
export { formatBytes } from "../capacity/index.js";
export { parseDf } from "../capacity/providers/postgres.js";

/** Incoming rows of a version, estimated with the target product's storage model from a sample. */
export function estimateStorage(dialect: Db["dialect"], source: Source) {
  return estimateRows(providerById(dialect), source.dataset.tables.map((table) => {
    const rows = source.tables.get(table.name)?.rows ?? [];
    return { table, rows: sampleRows(rows), count: rows.length };
  }));
}

/**
 * SQL agent tool check_capacity: the provider's deterministic tools read the database's size and limits,
 * then code decides safe, warn or reject. Tables the plan empties or replaces give their space back first.
 */
export async function checkCapacity(db: Db, source: Source, plan: SchemaPlan | undefined, database = source.project): Promise<CapacityCheck> {
  const provider = providerById(db.dialect);
  return assess({
    provider,
    probe: { provider: provider.id, query: db.query, close: async () => {} },
    database,
    tables: estimateStorage(db.dialect, source),
    replacedTables: (plan?.tables ?? []).filter((t) => t.action === "empty" || t.action === "recreate").map((t) => t.name),
  });
}
