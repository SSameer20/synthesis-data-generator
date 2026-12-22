"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { Conversation } from "@/lib/api";

const KeyPattern = createContext<RegExp | null>(null);

/** Recognized without knowing them: files, job and other ids, snake_case names, versions. */
const FILE = "[\\w./-]+\\.(?:csv|sql|jsonl?|xlsx|txt|pdf)";
const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const SNAKE = "[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+";
const COLUMN = "(?:\\.[a-z_]\\w*)?";

/** Highlights these names, and anything that looks like a file, id, snake_case name or version, in every InlineCode inside. */
export function KeyNames({ names, children }: { names: string[]; children: ReactNode }) {
  const key = [...new Set(names.filter(Boolean))].sort((a, b) => b.length - a.length).join("\n"); // the longest name wins
  const pattern = useMemo(() => {
    const known = key ? key.split("\n").map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) : [];
    return new RegExp(`(?<![\\w/-])(${[FILE, UUID, ...known.map((n) => n + COLUMN), SNAKE + COLUMN, "v\\d+"].join("|")})(?![\\w-])`, "g");
  }, [key]);
  return <KeyPattern value={pattern}>{children}</KeyPattern>;
}

/** Names worth highlighting from any project: a plain word such as "data" would light up in ordinary sentences. */
export const isDistinct = (name: string) => /[-_\d\s]/.test(name);

/** Projects, tables, files and jobs that a chat is about. */
export const chatNames = (conversation: Conversation) => [
  conversation.project,
  ...conversation.messages.flatMap((m) =>
    m.role === "user"
      ? [m.project ?? "", ...(m.jobs ?? []).map((j) => j.name), ...m.attachments.map((a) => a.name)]
      : [
          m.project,
          ...(m.result?.tables ?? []).map((t) => t.name),
          ...(m.records ?? []).map((r) => r.table),
          ...(m.diagram?.startsWith("erDiagram") ? [...m.diagram.matchAll(/^\s*(\w+)\s*\{/gm)].map((t) => t[1]) : []),
        ],
  ),
];

const Code = ({ children }: { children: string }) => <code className="inline-code" dir="ltr">{children}</code>;

/** Shows text with each `word` in backticks highlighted, **words** in bold, and inside KeyNames the key names too. Code stays as it is. */
export function InlineCode({ text }: { text: string }) {
  const pattern = useContext(KeyPattern);
  const code = /```|\bcreate table\b.*\(/i.test(text);
  const names = code ? null : pattern;
  const plain = (part: string, key: string) => (names ? part.split(names).map((piece, j) => (j % 2 ? <Code key={`${key}-${j}`}>{piece}</Code> : piece)) : part);
  // Bold is only read outside code, where ** can be part of the code itself.
  const rich = (part: string, key: string) =>
    code ? part : part.split(/\*\*(?=\S)([^*\n]+?)(?<=\S)\*\*/).map((piece, j) => (j % 2 ? <strong key={`${key}-b${j}`}>{plain(piece, `${key}-b${j}`)}</strong> : plain(piece, `${key}-${j}`)));
  // A capture group puts the highlighted parts at odd positions.
  return text.split(/(?<!`)`([^`\n]+)`(?!`)/).map((part, i) => (i % 2 ? <Code key={i}>{part}</Code> : rich(part, String(i))));
}
