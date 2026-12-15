"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n";
import { Icon } from "./icons";

const SQL_WORDS = new Set(
  "add all alter and any as asc avg begin between by case cast check coalesce column commit constraint count create cross current_date current_timestamp date default delete desc distinct drop else end except exists extract false fetch filter first foreign from full group having if ilike in index inner insert intersect interval into is join key last lateral left like limit max min natural next not now null nulls numeric offset on only or order outer over partition primary random recursive references returning right round row rows select set sum table then top true truncate union unique update using values view when where window with".split(" "),
);
/** Comments, texts, quoted names, numbers and words, in this order. */
const SQL_TOKEN = /(--[^\n]*|\/\*[\s\S]*?\*\/)|('(?:[^']|'')*')|("[^"]*"|`[^`]*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*)/g;

function highlightSql(code: string) {
  const parts: React.ReactNode[] = [];
  let from = 0;
  for (const match of code.matchAll(SQL_TOKEN)) {
    const [text, comment, string, , number, word] = match;
    const kind = comment ? "comment" : string ? "string" : number ? "number" : word && SQL_WORDS.has(word.toLowerCase()) ? "keyword" : null;
    if (!kind) continue;
    parts.push(code.slice(from, match.index), <span key={match.index} className={`code-${kind}`}>{text}</span>);
    from = match.index + text.length;
  }
  return [...parts, code.slice(from)];
}

/** Code with its language and a copy button, in the style of the shadcn code block. */
export function CodeBlock({ code, language = "" }: { code: string; language?: string }) {
  const { tr } = useI18n();
  const [copied, setCopied] = useState(false);
  const content = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      // Not allowed without HTTPS, except on localhost: select the code, so Ctrl+C or ⌘C copies it.
      getSelection()?.selectAllChildren(content.current!);
    }
  }

  return (
    <figure className="code-block" dir="ltr">
      <figcaption>
        <span>{language.toUpperCase() || "CODE"}</span>
        <button type="button" onClick={copy} aria-label={tr("Copy code")}>
          <Icon name={copied ? "check" : "copy"} />
          <span aria-live="polite">{tr(copied ? "Copied" : "Copy")}</span>
        </button>
      </figcaption>
      <pre tabIndex={0}><code ref={content}>{/^(sql|postgres\w*|mysql)$/i.test(language) ? highlightSql(code) : code}</code></pre>
    </figure>
  );
}
