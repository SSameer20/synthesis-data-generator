import { decide, estimateTable, runTools, type RowsSample } from "./engine.js";
import { mysql } from "./providers/mysql.js";
import { oracle } from "./providers/oracle.js";
import { postgres } from "./providers/postgres.js";
import { sqlserver } from "./providers/sqlserver.js";
import type { CapacityCheck, Probe, Provider, ProviderId, TableEstimate } from "./types.js";

export * from "./types.js";
export { decide, estimateFromSchema, estimateTable, formatBytes, WARN_USAGE } from "./engine.js";

/** Supported products. Adding one is a new file with its tools and size model. */
export const PROVIDERS: Provider[] = [postgres, sqlserver, oracle, mysql];

export const providerById = (id: ProviderId) => PROVIDERS.find((p) => p.id === id)!;

/** The product, from the connection string's scheme. Deterministic: the LLM never guesses it. */
export function providerFor(url: string): Provider {
  let protocol: string;
  try {
    protocol = new URL(url).protocol;
  } catch {
    throw new Error("This is not a connection string.");
  }
  const provider = PROVIDERS.find((p) => p.protocols.includes(protocol));
  if (!provider) throw new Error(`Unsupported database "${protocol}". Use ${PROVIDERS.flatMap((p) => p.protocols.slice(0, 1).map((s) => `${s}//`)).join(", ")}.`);
  return provider;
}

/** The tools a planner may choose from, as text for the LLM. Required ones run anyway. */
export const describeTools = (provider: Provider) =>
  provider.tools.map((t) => `- ${t.name}${t.required ? " (always runs)" : ""}: ${t.description}`).join("\n");

export interface AssessInput {
  provider: Provider;
  probe: Probe;
  database: string;
  /** Incoming rows per table, from CSV files or a schema estimate. */
  tables: TableEstimate[];
  /** Tools the planner picked; required tools are added. */
  tools?: string[];
  /** Tables the load empties or replaces: their space comes back first. */
  replacedTables?: string[];
}

/** Runs the provider's tools, then decides in code: safe, warn or reject. */
export async function assess(input: AssessInput): Promise<CapacityCheck> {
  const replacedTables = input.replacedTables ?? [];
  const { metrics, steps } = await runTools(input.provider, input.probe, input.tools ?? [], { database: input.database, replacedTables });
  return decide({ provider: input.provider.id, database: input.database, tables: input.tables, metrics, steps, replacedTables });
}

/** Incoming rows estimated with the provider's storage model. */
export const estimateRows = (provider: Provider, samples: RowsSample[]) => samples.map((s) => estimateTable(provider.size, s));
