import type { Dataset, Table } from "../pipeline/schema.js";
import type { CapacityCheck, CapacityTool, Decision, Metrics, Probe, Provider, SizeModel, TableEstimate, ToolContext } from "./types.js";

/** Pages are never full, and tables carry free space and system columns: estimates are raised by this much. */
export const FILL_FACTOR = 1.25;
/** Above this share of the available space the load may proceed, but with a warning. */
export const WARN_USAGE = 0.8;

/** Rows of one table to estimate: CSV cells in schema column order. */
export interface RowsSample {
  table: Table;
  rows: string[][];
  /** Rows that will be inserted; the sample is scaled up to this. Defaults to the sample's size. */
  count?: number;
}

const isIndexed = (table: Table, i: number) => {
  const c = table.columns[i];
  return c.primaryKey || c.unique || !!c.references || !!c.allowedValues;
};

/** Bytes one table takes once loaded, from real values. Deterministic: same rows, same answer. */
export function estimateTable(size: SizeModel, sample: RowsSample): TableEstimate {
  const { table, rows } = sample;
  const count = sample.count ?? rows.length;
  const sum = table.columns.map(() => 0);
  for (const row of rows) table.columns.forEach((c, j) => (sum[j] += size.valueBytes(c, row[j] ?? "", isIndexed(table, j))));
  const avg = sum.map((b) => (rows.length ? b / rows.length : 0));
  const rowBytes = size.rowOverhead + avg.reduce((a, b) => a + b, 0);
  const keys = table.columns.flatMap((c, j) => (c.primaryKey ? [j] : []));
  const keyBytes = keys.reduce((n, j) => n + avg[j], 0);
  const secondary = table.columns.flatMap((c, j) =>
    (c.unique && !(c.primaryKey && keys.length === 1)) || (size.indexesForeignKeys && c.references && !c.primaryKey) ? [j] : []);
  let indexPerRow = keys.length && !size.clusteredPrimaryKey ? keyBytes + size.indexOverhead : 0;
  for (const j of secondary) indexPerRow += avg[j] + size.indexOverhead + (size.secondaryCarriesKey ? keyBytes : 0);
  return { name: table.name, rows: count, bytes: Math.ceil(count * (rowBytes + indexPerRow) * FILL_FACTOR) };
}

/** A typical value per column type, for estimating tables that have no rows yet (only a schema). */
function typicalValue(table: Table, i: number): string {
  const c = table.columns[i];
  if (c.allowedValues?.length) return c.allowedValues.reduce((a, b) => (b.length > a.length ? b : a));
  switch (c.type) {
    case "integer": return "123456";
    case "decimal": return "12345.67";
    case "boolean": return "true";
    case "date": return "2026-01-15";
    case "datetime": return "2026-01-15T10:20:30Z";
    case "uuid": return "8f0e6f8e-1111-4c1e-9c1e-000000000001";
    case "json": return `{"key":"${"x".repeat(60)}"}`;
    case "xml": return `<item><name>${"x".repeat(50)}</name></item>`;
    default: {
      // Templates give the shape; free text is about a sentence.
      const length = c.template ? Math.max(8, c.template.replace(/\{[^}]+\}/g, "xxxxxxxx").length) : c.references || c.primaryKey ? 12 : 40;
      return "x".repeat(length);
    }
  }
}

/** Estimate from the schema alone: one typical row per table, times the row count. */
export function estimateFromSchema(size: SizeModel, dataset: Dataset, rowsPerTable: (table: Table) => number): TableEstimate[] {
  return dataset.tables.map((table) => estimateTable(size, { table, rows: [table.columns.map((_, i) => typicalValue(table, i))], count: rowsPerTable(table) }));
}

/** Runs the chosen tools, plus the required ones, in the provider's order. A failing tool is noted, not fatal. */
export async function runTools(provider: Provider, probe: Probe, chosen: string[], context: ToolContext): Promise<{ metrics: Metrics; steps: CapacityCheck["steps"] }> {
  const metrics: Metrics = { tableBytes: new Map(), limits: [], notes: [], facts: {} };
  const steps: CapacityCheck["steps"] = [];
  const run = provider.tools.filter((t) => t.required || chosen.includes(t.name));
  for (const tool of run) {
    try {
      steps.push({ tool: tool.name, found: await tool.run(probe, metrics, context) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      metrics.notes.push(`${tool.name}: ${message}`);
      steps.push({ tool: tool.name, found: "could not be read", error: message });
    }
  }
  return { metrics, steps };
}

export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (Math.abs(n) >= 1024 && i < units.length - 1) (n /= 1024), i++;
  return `${i === 0 ? n : n.toFixed(n < 10 ? 2 : 1)} ${units[i]}`;
}

/**
 * The decision, in code: reject when the rows need more than the smallest ceiling allows, warn when they
 * take more than 80% of it or no ceiling could be read, otherwise safe.
 */
export function decide(input: { provider: Provider["id"]; database: string; tables: TableEstimate[]; metrics: Metrics; steps: CapacityCheck["steps"]; replacedTables?: string[] }): CapacityCheck {
  const { metrics, tables } = input;
  const expectedBytes = tables.reduce((n, t) => n + t.bytes, 0);
  const rows = tables.reduce((n, t) => n + t.rows, 0);
  const freedBytes = (input.replacedTables ?? []).reduce((n, t) => n + (metrics.tableBytes.get(t) ?? 0), 0);
  const tightest = metrics.limits.length ? metrics.limits.reduce((a, b) => (b.bytes < a.bytes ? b : a)) : undefined;
  const need = `${formatBytes(expectedBytes)} for ${rows.toLocaleString("en")} rows`;
  const base = {
    provider: input.provider, database: input.database, expectedBytes, tables,
    databaseBytes: metrics.databaseBytes, usedBytes: metrics.usedBytes, freedBytes, limits: metrics.limits, steps: input.steps,
  };
  if (!tightest) {
    const why = metrics.notes.length ? metrics.notes.join("; ") : "the server did not report any storage limit";
    return {
      ...base, decision: "warn", ok: true, measuredBy: why,
      summary: `Warning: expected ${need}, but available storage is unknown (${why}). Make sure the server has at least ${formatBytes(expectedBytes)} free before inserting.`,
    };
  }
  const availableBytes = Math.max(0, tightest.bytes) + freedBytes;
  const usage = availableBytes ? expectedBytes / availableBytes : Infinity;
  const decision: Decision = expectedBytes > availableBytes ? "reject" : usage > WARN_USAGE ? "warn" : "safe";
  const shortfallBytes = decision === "reject" ? expectedBytes - availableBytes : undefined;
  const measuredBy = tightest.name;
  const summary =
    decision === "reject"
      ? `Rejected: not enough storage. Expected ${need}, but only ${formatBytes(availableBytes)} is available (${measuredBy}); short by ${formatBytes(shortfallBytes!)}. Nothing was inserted. Free space, grow the storage, or insert fewer rows.`
      : decision === "warn"
        ? `Warning: expected ${need} takes ${Math.round(usage * 100)}% of the ${formatBytes(availableBytes)} available (${measuredBy}). The insert fits, but leaves little room.`
        : `Safe: expected ${need}; ${formatBytes(availableBytes)} available (${measuredBy}), ${Math.round(usage * 100)}% of it used by this insert.`;
  return { ...base, availableBytes, shortfallBytes, usage, decision, ok: decision !== "reject", measuredBy, summary };
}

/** Helper for tools: adds a ceiling unless it is not a positive finite number. */
export function addLimit(metrics: Metrics, name: string, bytes: number | null | undefined): boolean {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return false;
  metrics.limits.push({ name, bytes: Math.max(0, bytes) });
  return true;
}

export type { CapacityTool };
