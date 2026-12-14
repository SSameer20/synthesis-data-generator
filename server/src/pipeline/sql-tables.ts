/** A table as far as a diagram needs it. A `Table` of a dataset fits too. */
export interface DrawnTable {
  name: string;
  description?: string;
  columns: { name: string; type: string; primaryKey?: boolean; nullable?: boolean; unique?: boolean; references?: string | null }[];
}

const NAME = String.raw`(?:"[^"]+"|\`[^\`]+\`|\[[^\]]+\]|[\w$]+)`;
const PATH = `${NAME}(?:\\s*\\.\\s*${NAME})*`;
const CREATE = new RegExp(`\\bCREATE\\s+(?:(?:GLOBAL|LOCAL|TEMP|TEMPORARY|UNLOGGED)\\s+)*TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${PATH})\\s*\\(`, "gi");
const ALTER_KEY = new RegExp(`\\bALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?(${PATH})\\s+(?:WITH\\s+CHECK\\s+)?ADD\\s+((?:CONSTRAINT\\s+${NAME}\\s+)?(?:PRIMARY\\s+KEY|FOREIGN\\s+KEY|UNIQUE)[^;]*);?`, "gi");
const TABLE_RULE = /^(?:CONSTRAINT|PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|EXCLUDE|KEY|INDEX|FULLTEXT|LIKE)\b/i;

/** The last part of a name, without quotes: public."users" -> users */
const bare = (path: string) => path.match(new RegExp(NAME, "g"))!.at(-1)!.replace(/^["`[]|["`\]]$/g, "");

/** End of the quoted text or comment that starts at `i`, or `i` when none does. */
function skip(sql: string, i: number): number {
  const two = sql.slice(i, i + 2);
  const end = two === "--" ? "\n" : two === "/*" ? "*/" : /['"`]/.test(sql[i]) ? sql[i] : "";
  if (!end) return i;
  const at = sql.indexOf(end, i + (end === "*/" ? 2 : 1));
  return at < 0 ? sql.length : at + end.length;
}

/** The parts between top-level commas, and where the bracket opened just before `start` closes. */
function splitBody(sql: string, start: number): { parts: string[]; end: number } | null {
  const parts: string[] = [];
  let part = "";
  let depth = 0;
  for (let i = start; i < sql.length; i++) {
    const next = skip(sql, i);
    if (next > i) {
      part += /^(--|\/\*)/.test(sql.slice(i, i + 2)) ? " " : sql.slice(i, next);
      i = next - 1;
    } else if (sql[i] === ")" && depth === 0) {
      return { parts: [...parts, part].map((p) => p.trim()).filter(Boolean), end: i + 1 };
    } else if (sql[i] === "," && depth === 0) {
      parts.push(part);
      part = "";
    } else {
      depth += sql[i] === "(" ? 1 : sql[i] === ")" ? -1 : 0;
      part += sql[i];
    }
  }
  return null; // cut off
}

function applyRule(table: DrawnTable, rule: string) {
  const match = new RegExp(`(PRIMARY\\s+KEY|FOREIGN\\s+KEY|UNIQUE)[^(]*\\(([^)]*)\\)(?:\\s*REFERENCES\\s+(${PATH}))?`, "i").exec(rule);
  if (!match) return;
  const names = match[2].split(",").map((n) => bare(n.trim() || "_").toLowerCase());
  for (const column of table.columns.filter((c) => names.includes(c.name.toLowerCase()))) {
    if (/^P/i.test(match[1])) Object.assign(column, { primaryKey: true, nullable: false });
    else if (match[3]) column.references = bare(match[3]);
    else if (names.length === 1) column.unique = true;
  }
}

/** Reads the CREATE TABLE statements in a text, such as a message with an attached .sql file. */
export function readSqlTables(text: string): { tables: DrawnTable[]; sql: string; rest: string } {
  const tables: DrawnTable[] = [];
  const statements: string[] = [];
  let rest = "";
  let from = 0;
  for (const match of text.matchAll(CREATE)) {
    if (match.index < from) continue;
    const body = splitBody(text, match.index + match[0].length);
    if (!body) continue;
    const table: DrawnTable = { name: bare(match[1]), columns: [] };
    for (const part of body.parts) {
      const column = TABLE_RULE.test(part) ? null : new RegExp(`^(${NAME})\\s+([A-Za-z]\\w*)([\\s\\S]*)$`).exec(part);
      if (!column) continue;
      const rules = column[3].replace(/'(?:[^']|'')*'/g, "''");
      const primaryKey = /\bPRIMARY\s+KEY\b/i.test(rules);
      const parent = new RegExp(`\\bREFERENCES\\s+(${PATH})`, "i").exec(rules);
      table.columns.push({
        name: bare(column[1]), type: column[2].toLowerCase(), primaryKey,
        nullable: !primaryKey && !/\bNOT\s+NULL\b/i.test(rules), unique: /\bUNIQUE\b/i.test(rules), references: parent && bare(parent[1]),
      });
    }
    for (const part of body.parts) if (TABLE_RULE.test(part)) applyRule(table, part);
    if (!table.columns.length) continue;
    tables.push(table);
    statements.push(`${text.slice(match.index, body.end)};`);
    rest += `${text.slice(from, match.index)}(table ${table.name})`;
    from = text[body.end] === ";" ? body.end + 1 : body.end;
  }
  rest += text.slice(from);
  if (tables.length) {
    // Database dumps add their keys afterwards.
    for (const [statement, path, rule] of text.matchAll(ALTER_KEY)) {
      const table = tables.find((t) => t.name.toLowerCase() === bare(path).toLowerCase());
      if (!table) continue;
      applyRule(table, rule);
      statements.push(statement);
      rest = rest.replace(statement, () => "");
    }
  }
  return { tables, sql: statements.join("\n"), rest };
}
