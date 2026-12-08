import { randomInt } from "node:crypto";
import { faker } from "@faker-js/faker";

/** Placeholders the research agent may use. `{name:lower}` gives a lowercase a-z0-9 form. */
const WORDS: Record<string, () => string> = {
  first_name: () => faker.person.firstName(),
  middle_name: () => faker.person.middleName(),
  last_name: () => faker.person.lastName(),
  job_title: () => faker.person.jobTitle(),
  company: () => faker.company.name(),
  street: () => faker.location.streetAddress(),
  city: () => faker.location.city(),
  state: () => faker.location.state(),
  country: () => faker.location.country(),
  zip: () => faker.location.zipCode("#####"),
  ip: () => faker.internet.ipv4(),
};

export const TEMPLATE_HELP = `${Object.keys(WORDS).map((w) => `{${w}}`).join(" ")} {digits:N} {letters:N} (A-Z) {seq} (6-digit row number). {street} already has a house number. Add :lower to a word for lowercase a-z0-9, e.g. {first_name:lower}`;

const PLACEHOLDER = /\{([a-z_]+)(?::([a-z0-9]+))?\}/g;

const repeat = (count: number, next: () => string) => Array.from({ length: count }, next).join("");

/** Fills a template. Columns of one row share `words`, so a name and an email match. */
export function renderTemplate(template: string, index: number, words: Map<string, string>): string {
  return template.replace(PLACEHOLDER, (_, name: string, option?: string) => {
    if (name === "seq") return String(index + 1).padStart(6, "0");
    if (name === "digits") return repeat(Number(option), () => String(randomInt(10)));
    if (name === "letters") return repeat(Number(option), () => String.fromCharCode(65 + randomInt(26)));
    const word = words.get(name) ?? WORDS[name]();
    words.set(name, word);
    return option === "lower" ? word.toLowerCase().replace(/[^a-z0-9]/g, "") : word;
  });
}

/** Returns why a template cannot be used, or null when it is fine. */
export function findTemplateProblem(template: string, unique: boolean): string | null {
  for (const [text, name, option] of template.matchAll(PLACEHOLDER)) {
    const counted = name === "digits" || name === "letters";
    const valid = counted
      ? /^([1-9]|[1-3]\d)$/.test(option ?? "")
      : name === "seq" ? !option : Object.hasOwn(WORDS, name) && (!option || option === "lower");
    if (!valid) return `template has unknown placeholder ${text}.`;
  }
  const rest = template.replace(PLACEHOLDER, "");
  if (/[{}]/.test(rest)) return "template has an unknown placeholder or stray brace.";
  if (rest === template) return "template has no placeholder, so every row would be the same.";
  const random = [...template.matchAll(/\{(?:digits|letters):(\d+)\}/g)].reduce((sum, m) => sum + Number(m[1]), 0);
  if (unique && !template.includes("{seq}") && random < 8) return "unique template needs {seq}.";
  return null;
}
