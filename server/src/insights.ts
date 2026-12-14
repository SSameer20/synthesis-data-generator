import { stat } from "node:fs/promises";
import path from "node:path";
import { getCsvIndex, parseCsv, readChunks } from "./pipeline/csv.js";
import type { Column, Dataset, Table } from "./pipeline/schema.js";
import { readSchema, versionDir } from "./pipeline/storage.js";

export type Domain = "healthcare" | "finance" | "ecommerce" | "saas" | "general";

export interface Figure {
  label: string;
  value: number;
  /** Table (and column) it comes from. */
  source: string;
  table: string;
  decimals: number;
}

export interface Breakdown {
  label: string;
  table: string;
  column: string;
  /** Most common first. */
  items: { value: string; count: number }[];
  /** Rows with a value. */
  total: number;
}

export interface Insights {
  domain: Domain;
  rows: number;
  tables: number;
  relationships: number;
  bytes: number;
  /** Share of cells with a value, 0 to 1. */
  completeness: number;
  figures: Figure[];
  breakdowns: Breakdown[];
}

/** Figures to look for, most telling first. See `mentions` for how words are matched. */
type Wanted =
  | { label: string; count: string }
  | { label: string; of: string; per: string }
  | { label: string; sum: string; in?: string }
  | { label: string; average: string; in?: string };

interface DomainRules {
  /** Words that give the domain away in table and column names. */
  words: string;
  figures: Wanted[];
  breakdowns: { label: string; column: string; in?: string }[];
}

const MONEY = "amount|total|price|cost|charge|fee|revenue";

const DOMAINS: Record<Exclude<Domain, "general">, DomainRules> = {
  healthcare: {
    words: "patient|doctor|physician|nurse|clinic|hospital|diagnos[ei]s|appointment|prescription|medication|encounter|admission|lab|ward|treatment|medical|specialty|insurer",
    figures: [
      { label: "Patients", count: "patient" },
      { label: "Care providers", count: "doctor|physician|provider|nurse|clinician" },
      { label: "Visits per patient", of: "appointment|visit|encounter|admission", per: "patient" },
      { label: "Prescriptions", count: "prescription|medication" },
      { label: "Average bill", average: MONEY, in: "bill|claim|invoice|payment|appointment|visit|encounter|admission" },
    ],
    breakdowns: [
      { label: "Visit status", column: "status", in: "appointment|visit|encounter|admission" },
      { label: "Specialties", column: "specialty|speciality|department" },
      { label: "Diagnoses", column: "diagnos[ei]s|condition|severity" },
      { label: "Patient gender", column: "gender|sex" },
    ],
  },
  finance: {
    words: "account|transaction|bank|loan|ledger|portfolio|balance|branch|deposit|withdrawal|credit|debit|trade|card|iban|fraud|merchant|interest|currency",
    figures: [
      { label: "Customers", count: "customer|user|client|holder" },
      { label: "Accounts", count: "account" },
      { label: "Total balance", sum: "balance" },
      { label: "Average transaction", average: MONEY, in: "transaction|payment|transfer|trade" },
      { label: "Transactions per account", of: "transaction", per: "account" },
      { label: "Loan volume", sum: "principal|amount", in: "loan" },
    ],
    breakdowns: [
      { label: "Account types", column: "type|account_type", in: "account" },
      { label: "Transaction types", column: "type|transaction_type|category", in: "transaction|payment" },
      { label: "Transaction status", column: "status", in: "transaction|payment|loan" },
      { label: "Account status", column: "status", in: "account" },
    ],
  },
  ecommerce: {
    words: "product|order|cart|sku|inventory|shipment|shipping|review|category|store|coupon|warehouse|discount|delivery",
    figures: [
      { label: "Customers", count: "customer|user|buyer|client" },
      { label: "Products", count: "product|item" },
      { label: "Revenue", sum: MONEY, in: "order|payment|sale" },
      { label: "Average order value", average: MONEY, in: "order|sale" },
      { label: "Orders per customer", of: "order|sale", per: "customer|user|buyer|client" },
      { label: "Average rating", average: "rating|stars|score", in: "review|rating|product" },
    ],
    breakdowns: [
      { label: "Order status", column: "status|order_status", in: "order|sale" },
      { label: "Product categories", column: "category|department", in: "product|item" },
      { label: "Payment methods", column: "method|payment_method|payment_type" },
    ],
  },
  saas: {
    words: "subscription|plan|tenant|organi[sz]ation|workspace|invoice|seat|feature|member|billing|usage|trial|license",
    figures: [
      { label: "Organizations", count: "organi[sz]ation|tenant|workspace|company" },
      { label: "Users", count: "user|customer|member" },
      { label: "Subscriptions", count: "subscription" },
      { label: "Average plan price", average: "price|monthly_price|cost|amount", in: "plan|subscription" },
      { label: "Billed in total", sum: MONEY, in: "invoice|payment|billing" },
    ],
    breakdowns: [
      { label: "Subscription status", column: "status", in: "subscription" },
      { label: "Plans", column: "plan|tier|plan_name|period", in: "subscription|plan|user" },
      { label: "Member roles", column: "role" },
    ],
  },
};

const MAX_FIGURES = 4;
const MAX_BREAKDOWNS = 3;
const MAX_ITEMS = 5;

/** "OrderItems" and "order_items" read the same. */
const snake = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
/** Whole words, also in the plural: "plan" is in "plans" and "plan_name", not in "planets". */
const mentions = (name: string, words: string) => new RegExp(`(^|_)(${words.replace(/y(?=\||$)/g, "(y|ie)")})(s|es)?(_|$)`).test(snake(name));

/** "customer_type" as "Customer type". */
const sentence = (name: string) => snake(name).replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());

/** The domain whose words appear most in the names. Table names count three times. */
export function detectDomain(dataset: Dataset): Domain {
  let best: Domain = "general";
  let most = 2; // one column name alone is not a domain
  for (const [domain, { words }] of Object.entries(DOMAINS) as [Exclude<Domain, "general">, DomainRules][]) {
    let score = 0;
    for (const t of dataset.tables) {
      if (mentions(t.name, words)) score += 3;
      for (const c of t.columns) if (!c.references && mentions(c.name, words)) score++;
    }
    if (score > most) [best, most] = [domain, score];
  }
  return best;
}

/** What to add up while reading a table. */
interface Tally {
  table: Table;
  position: number;
  sum: number;
  count: number;
  values?: Map<string, number>;
}

const isKey = (c: Column) => c.primaryKey || !!c.references || c.type === "uuid";
const isNumber = (c: Column) => !isKey(c) && !c.unique && (c.type === "decimal" || c.type === "integer");
const isCategory = (c: Column) => !isKey(c) && (!!c.allowedValues || c.type === "boolean");

/** The shortest matching name: "orders" before "order_items". */
const findTable = (dataset: Dataset, words: string) =>
  dataset.tables.filter((t) => mentions(t.name, words)).sort((a, b) => a.name.length - b.name.length)[0] as Table | undefined;

function findColumn(dataset: Dataset, words: string, tables: string | undefined, fits: (c: Column) => boolean): { table: Table; position: number } | undefined {
  const candidates = dataset.tables
    .filter((t) => !tables || mentions(t.name, tables))
    .flatMap((table) => table.columns.flatMap((c, position) => (fits(c) && mentions(c.name, words) ? [{ table, position, exact: new RegExp(`^(${words})$`).test(snake(c.name)) }] : [])));
  return candidates.find((c) => c.exact) ?? candidates[0];
}

async function compute(dataset: Dataset, folder: string): Promise<Insights> {
  const domain = detectDomain(dataset);
  const rules: DomainRules = domain === "general" ? { words: "", figures: [], breakdowns: [] } : DOMAINS[domain];
  const tallies: Tally[] = [];
  const tally = (table: Table, position: number, values = false): Tally => {
    const entry: Tally = { table, position, sum: 0, count: 0, ...(values && { values: new Map() }) };
    tallies.push(entry);
    return entry;
  };

  // First decide what to measure, so each file is read only once.
  const rows = new Map<string, number>();
  const figures: (() => Figure | undefined)[] = [];
  for (const f of rules.figures) {
    if ("count" in f) {
      const table = findTable(dataset, f.count);
      if (table) figures.push(() => ({ label: f.label, value: rows.get(table.name)!, source: table.name, table: table.name, decimals: 0 }));
    } else if ("of" in f) {
      const [many, one] = [findTable(dataset, f.of), findTable(dataset, f.per)];
      if (many && one && many !== one) {
        figures.push(() => (rows.get(one.name) ? { label: f.label, value: rows.get(many.name)! / rows.get(one.name)!, source: `${many.name} / ${one.name}`, table: many.name, decimals: 1 } : undefined));
      }
    } else {
      const found = findColumn(dataset, "sum" in f ? f.sum : f.average, f.in, isNumber);
      if (!found) continue;
      const { name } = found.table.columns[found.position];
      const cents = /cents$/i.test(name) ? 100 : 1;
      const t = tally(found.table, found.position);
      figures.push(() => (t.count ? { label: f.label, value: t.sum / cents / ("sum" in f ? 1 : t.count), source: `${found.table.name}.${name}`, table: found.table.name, decimals: 2 } : undefined));
    }
  }
  const breakdowns: { label: string; tally: Tally }[] = [];
  const addBreakdown = (label: string, table: Table, position: number) => {
    if (breakdowns.length < MAX_BREAKDOWNS && !breakdowns.some((b) => b.tally.table === table && b.tally.position === position)) breakdowns.push({ label, tally: tally(table, position, true) });
  };
  for (const b of rules.breakdowns) {
    const found = findColumn(dataset, b.column, b.in, isCategory);
    if (found) addBreakdown(b.label, found.table, found.position);
  }
  // Whatever the domain, other categories are better than an empty space.
  for (const table of dataset.tables) {
    for (const [position, c] of table.columns.entries()) if (c.allowedValues) addBreakdown(sentence(c.name), table, position);
  }

  let cells = 0;
  let empty = 0;
  let bytes = 0;
  for (const table of dataset.tables) {
    rows.set(table.name, 0);
    const index = await getCsvIndex(path.join(folder, `${table.name}.csv`)).catch(() => null);
    if (!index) continue;
    rows.set(table.name, index.rows);
    bytes += index.size;
    cells += index.rows * index.columns.length;
    const own = tallies.filter((t) => t.table === table).map((t) => ({ t, at: index.columns.indexOf(table.columns[t.position].name) })).filter(({ at }) => at >= 0);
    // Tables without optional columns or figures have nothing to add up.
    if (!own.length && !table.columns.some((c) => c.nullable)) continue;
    for await (const text of readChunks(index)) {
      for (const row of parseCsv(text)) {
        for (const cell of row) if (cell === "") empty++;
        for (const { t, at } of own) {
          const cell = row[at];
          if (!cell) continue;
          t.count++;
          if (t.values) t.values.set(cell, (t.values.get(cell) ?? 0) + 1);
          else t.sum += Number(cell) || 0;
        }
      }
    }
  }

  return {
    domain,
    rows: [...rows.values()].reduce((a, b) => a + b, 0),
    tables: dataset.tables.length,
    relationships: dataset.tables.reduce((n, t) => n + t.columns.filter((c) => c.references).length, 0),
    bytes,
    completeness: cells ? 1 - empty / cells : 1,
    figures: figures.flatMap((f) => f() ?? []).slice(0, MAX_FIGURES),
    breakdowns: breakdowns.filter((b) => b.tally.count > 0).map(({ label, tally: t }) => {
      const sorted = [...t.values!].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);
      const rest = sorted.slice(MAX_ITEMS).reduce((n, i) => n + i.count, 0);
      return {
        label, table: t.table.name, column: t.table.columns[t.position].name, total: t.count,
        items: [...sorted.slice(0, MAX_ITEMS), ...(rest ? [{ value: "Other", count: rest }] : [])],
      };
    }),
  };
}

const MAX_CACHED = 50;
const cache = new Map<string, { stamp: string; insights: Promise<Insights> }>();

/** Domain and key figures of one version, from its files. No LLM. Kept until a file changes. */
export async function getInsights(project: string, version: string): Promise<Insights | undefined> {
  const dataset = await readSchema(project, version).catch(() => undefined);
  if (!dataset) return undefined;
  const folder = versionDir(project, version);
  const stamps = await Promise.all(["schema.json", ...dataset.tables.map((t) => `${t.name}.csv`)].map((f) => stat(path.join(folder, f)).then((s) => `${s.mtimeMs}/${s.size}`, () => "-")));
  const stamp = stamps.join();
  const known = cache.get(folder);
  if (known?.stamp === stamp) return known.insights;
  const insights = compute(dataset, folder);
  cache.delete(folder);
  cache.set(folder, { stamp, insights });
  insights.catch(() => cache.get(folder)?.insights === insights && cache.delete(folder));
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
  return insights;
}
