import { checkCell, normalizeDataset, type Column, type Dataset, type Table } from "./schema.js";
import { findTemplateProblem, renderTemplate } from "./template.js";

const PHONE = "+1-{digits:3}-{digits:3}-{digits:4}";
const EMAIL = "{first_name:lower}.{last_name:lower}{seq}@example.com";
const FULL_NAME = "{first_name} {last_name}";
/** Placeholders models invent, as ones that exist. */
const ALIASES: Record<string, string> = {
  phone: PHONE, phone_number: PHONE, email: EMAIL, name: FULL_NAME, full_name: FULL_NAME, address: "{street}", street_address: "{street}",
  company_name: "{company}", zip_code: "{zip}", postal_code: "{zip}", number: "{digits:4}", digits: "{digits:4}", letters: "{letters:3}", id: "{seq}", index: "{seq}",
};

/** What a column of this name usually holds. */
const byName = (name: string) => (/phone|mobile|fax/i.test(name) ? PHONE : /e?mail/i.test(name) ? EMAIL : null);

function repairTemplate(c: Column): Pick<Column, "template" | "pattern"> {
  let template = c.template;
  if (template) {
    template = template.replace(/\{\{?\s*(\w+)\s*\}?\}/g, (text, name) => ALIASES[name] ?? `{${name}}`);
    if (c.unique && findTemplateProblem(template, true) === "unique template needs {seq}.") template = template.includes("@") ? template.replace("@", "{seq}@") : `${template}{seq}`;
    if (findTemplateProblem(template, c.unique)) template = byName(c.name); // null: the model writes the values as free text
  }
  if (!template) return { template: null, pattern: null };
  const fits = !c.pattern || [0, 1, 2, 999_999, 1_000_000].every((i) => checkCell(c, renderTemplate(template, i, new Map())) === null);
  return { template, pattern: fits ? c.pattern : null };
}

function repairRange(c: Column, earlier: Column[]): Partial<Column> {
  const number = (v: string | null) => (v === null ? null : c.type === "date" || c.type === "datetime" ? Date.parse(v) : Number(v));
  let { min, max } = c;
  if (Number.isNaN(number(min))) min = null;
  if (Number.isNaN(number(max))) max = null;
  if (min !== null && max !== null && number(min)! > number(max)!) [min, max] = [max, min];
  const floor = earlier.find((o) => o.name === c.notBefore && o.type === c.type && !o.allowedValues && !o.unique && !o.references && !o.primaryKey);
  if (!floor) return { min, max, notBefore: null };
  const floorMax = number(floor.max);
  return { min, notBefore: c.notBefore, max: floorMax === null ? null : max !== null && number(max)! < floorMax ? floor.max : max };
}

function repairKeys(table: Table): Column[] {
  const columns = table.columns.filter((c, i) => table.columns.findIndex((o) => o.name === c.name) === i);
  const keys = columns.filter((c) => c.primaryKey);
  if (keys.length === 1 && !keys[0].references && ["integer", "uuid", "string"].includes(keys[0].type)) return columns;
  // None, a composite key, or a key that is also a foreign key: the table gets an id of its own.
  const others = columns.map((c) => ({ ...c, primaryKey: false }));
  const id = keys.find((c) => !c.references && keys.length > 1) ?? columns.find((c) => !c.references && /^id$/i.test(c.name));
  if (id) return others.map((c) => (c.name === id.name ? { ...c, primaryKey: true, type: ["integer", "uuid", "string"].includes(c.type) ? c.type : "integer" } : c));
  const name = others.some((c) => c.name.toLowerCase() === "id") ? `${table.name}_key` : "id";
  return [{ ...others[0], name, type: "integer", description: "", primaryKey: true, nullable: false, unique: false, references: null, allowedValues: null, template: null, pattern: null, min: null, max: null, notBefore: null }, ...others];
}

/**
 * Makes a design usable without asking the model again, which takes a local model minutes. It may give up a
 * detail, such as a pattern no template value matches, so hosted models get one chance to fix it themselves.
 */
export function repairDataset(dataset: Dataset): Dataset {
  const names = new Set(dataset.tables.map((t) => t.name));
  const tables = dataset.tables.map((table) => {
    const columns: Column[] = [];
    for (const c of repairKeys(table)) {
      const allowedValues = c.allowedValues?.filter((v) => checkCell({ ...c, allowedValues: null, pattern: null, min: null, max: null }, v) === null) ?? null;
      const fixed: Column = { ...c, references: c.references && names.has(c.references) ? c.references : null, allowedValues: allowedValues?.length ? allowedValues : null };
      if (fixed.type === "string") Object.assign(fixed, repairTemplate(fixed));
      else if (!fixed.allowedValues) Object.assign(fixed, repairRange(fixed, columns));
      columns.push(fixed);
    }
    return { ...table, columns };
  });
  return normalizeDataset({ tables });
}
