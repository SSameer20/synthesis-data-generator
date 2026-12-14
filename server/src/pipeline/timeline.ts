import * as z from "zod";

/** One finished request with the exact names in it. Written by code, so compaction cannot lose or misspell them. */
export const timelineEntrySchema = z.object({
  /** Position in the conversation, from 1. */
  n: z.number(),
  request: z.string(),
  outcome: z.string(),
  /** Version of this project that was created or read. */
  version: z.string().optional(),
  /** Other projects, with the version when known. */
  projects: z.array(z.string()),
  tables: z.array(z.string()),
  jobs: z.array(z.string()),
  files: z.array(z.string()),
});

export type TimelineEntry = z.infer<typeof timelineEntrySchema>;

const MAX_TEXT = 160;
const MAX_TABLES = 30;
/** Older entries are only listed by name. */
const MAX_DETAILED = 20;

const unique = (items: string[]) => [...new Set(items)];
const all = (text: string, pattern: RegExp, name: (match: RegExpMatchArray) => string) => unique([...text.matchAll(pattern)].map(name));
const isWordIn = (text: string, word: string) => new RegExp(`(?<![\\w])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`, "i").test(text);

export function shortText(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > MAX_TEXT ? `${line.slice(0, MAX_TEXT)}...` : line;
}

/** The words the user typed, without the attached files, job details and questions added to them. */
const typedWords = (message: string) => message.split(/\n\n(?:Attached file|Tagged|Capacity check) ?/)[0];

interface Finished {
  project: string;
  /** The messages of the request: the first one and any answers to questions. */
  messages: string[];
  outcome: string;
  version?: string;
  /** Tables that certainly belong to the request. */
  tables?: string[];
  /** Tables to look for in the text. */
  knownTables: string[];
}

export function createEntry(timeline: TimelineEntry[], { project, messages, outcome, version, tables = [], knownTables }: Finished): TimelineEntry {
  const own = messages.filter((m) => !/^\((questions asked|not created):/.test(m));
  const text = own.join("\n");
  const jobs = [...text.matchAll(/^Tagged Export job "(.*)": project (.+?) (v\d+) into database (.+?) \(/gm)];
  const tagged = [...text.matchAll(/^Tagged version (v\d+) of project (.+?): questions and records/gm)];
  return {
    n: (timeline.at(-1)?.n ?? 0) + 1,
    request: shortText(own.map(typedWords).join(" / ")),
    outcome: shortText(outcome),
    version: version ?? tagged.find((t) => t[2] === project)?.[1],
    projects: unique([...jobs.map((j) => `${j[2]} ${j[3]}`), ...tagged.map((t) => `${t[2]} ${t[1]}`)].filter((p) => p.replace(/ v\d+$/, "") !== project)),
    tables: unique([...tables, ...knownTables.filter((t) => isWordIn(`${text}\n${outcome}`, t))]),
    jobs: unique(jobs.map((j) => `"${j[1]}" (${j[2]} ${j[3]} into ${j[4]})`)),
    files: all(text, /^Attached file "(.*)":$/gm, (m) => m[1]),
  };
}

function nameList(entries: TimelineEntry[]): string {
  const tables = unique(entries.flatMap((e) => e.tables));
  const parts: [string, string[]][] = [
    ["version", unique(entries.flatMap((e) => e.version ?? []))],
    ["other projects", unique(entries.flatMap((e) => e.projects))],
    ["export jobs", unique(entries.flatMap((e) => e.jobs))],
    ["tables", tables.length > MAX_TABLES ? [...tables.slice(0, MAX_TABLES), `${tables.length - MAX_TABLES} more`] : tables],
    ["files", unique(entries.flatMap((e) => e.files))],
  ];
  return parts.filter(([, names]) => names.length).map(([label, names]) => `${label}: ${names.join(", ")}`).join("; ");
}

/** The log as text, oldest first. */
export function describeTimeline(timeline: TimelineEntry[]): string {
  const old = timeline.slice(0, -MAX_DETAILED);
  return [
    ...(old.length ? [`1-${old.at(-1)!.n}. Names used, in order: ${nameList(old) || "none"}`] : []),
    ...timeline.slice(-MAX_DETAILED).map((e) => {
      const names = nameList([e]);
      return `${e.n}. "${e.request}" -> ${e.outcome}${names && ` [${names}]`}`;
    }),
  ].join("\n");
}
