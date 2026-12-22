"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { errorMessage, getDatabases, getProject, getSchemaReference, getTargets, uploadAttachment, type MessageInput, type Targets } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { textFormat } from "@/lib/language";
import { useShell, type Draft } from "./app-shell";
import { Icon } from "./icons";

const FILE_TYPES = ".json,.csv,.xlsx,.sql,.txt,.pdf";
const MAX_FILES = 5;
const MAX_MATCHES = 8;
const MAX_JOBS = 3;

/** The tags of a draft as the text they show in the message box, such as "@shop-v2" or "@db:prod/sales". */
function tagTokens(draft: Draft): string[] {
  return [
    ...(draft.project ? [`@${draft.project}${draft.version ? `-${draft.version}` : ""}`] : []),
    ...(draft.jobs ?? []).map((j) => `@${j.name}`),
    ...draft.attachments.flatMap((a) => (a.tag ? [`@${a.tag}`] : [])),
  ];
}

/** Drops tags whose text the user deleted from the box. */
function keepTyped(draft: Draft, text: string): Partial<Draft> {
  const has = (token: string) => text.includes(token);
  const projectToken = draft.project ? `@${draft.project}${draft.version ? `-${draft.version}` : ""}` : "";
  return {
    text,
    ...(draft.project && !has(projectToken) && { project: undefined, version: undefined }),
    jobs: draft.jobs?.filter((j) => has(`@${j.name}`)),
    attachments: draft.attachments.filter((a) => !a.tag || has(`@${a.tag}`)),
  };
}

/** The text split into plain parts and tag parts, for the highlight layer behind the text box. */
function highlight(text: string, tokens: string[]): { text: string; tag: boolean }[] {
  const sorted = [...new Set(tokens)].sort((a, b) => b.length - a.length);
  const parts: { text: string; tag: boolean }[] = [];
  let i = 0;
  let plain = "";
  while (i < text.length) {
    const token = sorted.find((t) => text.startsWith(t, i));
    if (token) {
      if (plain) parts.push({ text: plain, tag: false });
      parts.push({ text: token, tag: true });
      plain = "";
      i += token.length;
    } else {
      plain += text[i++];
    }
  }
  if (plain) parts.push({ text: plain, tag: false });
  return parts;
}

/** The message without its tag texts: tags travel as fields. */
function withoutTags(text: string, tokens: string[]): string {
  let out = text;
  for (const t of [...tokens].sort((a, b) => b.length - a.length)) out = out.split(t).join(" ");
  return out.replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim();
}

interface Mention {
  /** connection and hint only narrow the list; the others tag something. */
  kind: "project" | "version" | "job" | "connection" | "database" | "hint";
  key: string;
  label: string;
  /** Project name, job id, connection id, or "<connection id>/<database>". */
  value: string;
  /** For a version: its project. For a database: "<connection name>/<database>". */
  extra?: string;
  detail?: string;
}

export interface ComposerHandle {
  setText: (text: string) => void;
  pickFiles: () => void;
}

interface Props {
  /** Conversation id, or "new". */
  draftKey: string;
  placeholder: string;
  /** Writing direction of the empty box; typed text sets its own. */
  dir?: "ltr" | "rtl";
  disabled?: boolean;
  onSend: (message: MessageInput) => Promise<void>;
  handle?: RefObject<ComposerHandle | null>;
}

/** The message box. Typing @ opens the project list; + adds files. */
export function Composer({ draftKey, placeholder, dir = "ltr", disabled = false, onSend, handle }: Props) {
  const { tr, msg, time } = useI18n();
  const { projects, jobs, drafts, renames } = useShell();
  const [draft, setDraftState] = useState<Draft>(() => drafts.current.get(draftKey) ?? { text: "", attachments: [] });
  const [mention, setMention] = useState<{ start: number; end: number; query: string } | null>(null);
  const [highlighted, setHighlighted] = useState(0);
  const [busy, setBusy] = useState<"sending" | "reading" | null>(null);
  const [error, setError] = useState("");
  // Loaded on demand while typing a tag.
  const [targets, setTargets] = useState<Targets | null>(null);
  const [versions, setVersions] = useState<Record<string, string[]>>({});
  const [databases, setDatabases] = useState<Record<string, string[] | "error">>({});
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const mirror = useRef<HTMLDivElement>(null);

  function setDraft(change: Partial<Draft>) {
    // The shell's copy is the source, so a change made during an upload is not lost.
    const next = { ...(drafts.current.get(draftKey) ?? draft), ...change };
    drafts.current.set(draftKey, next);
    setDraftState(next);
  }

  useEffect(() => {
    const saved = drafts.current.get(draftKey);
    if (renames && saved) setDraftState({ ...saved }); // the tagged project may have a new name
  }, [renames, drafts, draftKey]);

  // Grow with the text, up to the CSS max-height.
  useEffect(() => {
    const box = input.current!;
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
  }, [draft.text]);

  useEffect(() => {
    if (!handle) return;
    handle.current = {
      setText: (text) => {
        setDraft({ text });
        input.current?.focus();
      },
      pickFiles: () => picker.current?.click(),
    };
  });

  // What the tag being typed refers to:
  //   @db:        saved connections, then @db:<connection>/ its databases (attaches the schema to replicate)
  //   @<project>- that project's versions and export jobs
  //   @<text>     projects, then export jobs
  const raw = mention?.query ?? "";
  const query = raw.toLowerCase();
  const dbQuery = query.startsWith("db:") ? raw.slice(3) : undefined;
  const connectionPart = dbQuery?.includes("/") ? dbQuery.slice(0, dbQuery.indexOf("/")) : undefined;
  const connection = connectionPart !== undefined ? targets?.connections.find((c) => c.name.toLowerCase() === connectionPart.toLowerCase()) : undefined;
  // The longest project name followed by "-": names may contain dashes themselves.
  const versionProject = dbQuery === undefined
    ? projects.filter((p) => query.startsWith(`${p.toLowerCase()}-`)).sort((a, b) => b.length - a.length)[0]
    : undefined;

  useEffect(() => {
    if (dbQuery !== undefined && !targets) getTargets().then(setTargets, () => setTargets({ connections: [], projects: {} }));
  }, [dbQuery, targets]);
  useEffect(() => {
    if (connection && !databases[connection.id]) {
      getDatabases(connection.id).then((list) => setDatabases((d) => ({ ...d, [connection.id]: list })), () => setDatabases((d) => ({ ...d, [connection.id]: "error" })));
    }
  }, [connection, databases]);
  useEffect(() => {
    if (versionProject && !versions[versionProject]) {
      getProject(versionProject).then((p) => setVersions((v) => ({ ...v, [versionProject]: p.versions.map((x) => x.version) })), () => setVersions((v) => ({ ...v, [versionProject]: [] })));
    }
  }, [versionProject, versions]);

  let matches: Mention[] = [];
  let empty = tr("No projects or jobs yet.");
  if (mention && dbQuery !== undefined) {
    if (connectionPart === undefined) {
      empty = tr(targets ? "No saved connections. Add one in Settings." : "Loading connections…");
      matches = (targets?.connections ?? [])
        .filter((c) => c.name.toLowerCase().includes(dbQuery.toLowerCase()))
        .map((c) => ({ kind: "connection", key: `c:${c.id}`, label: `db:${c.name}`, value: c.id, detail: `${c.dialect} · ${tr("pick a database")}` }));
    } else if (!connection) {
      empty = targets ? tr('No connection named "{name}".', { name: connectionPart }) : tr("Loading connections…");
    } else {
      const list = databases[connection.id];
      const dbText = dbQuery.slice(dbQuery.indexOf("/") + 1).toLowerCase();
      empty = tr(list === "error" ? "Cannot list databases on this connection." : list ? "No matching databases." : "Loading databases…");
      matches = (Array.isArray(list) ? list : [])
        .filter((d) => d.toLowerCase().includes(dbText))
        .map((d) => ({ kind: "database", key: `d:${connection.id}/${d}`, label: `db:${connection.name}/${d}`, value: `${connection.id}/${d}`, extra: `${connection.name}/${d}`, detail: tr("replicate schema") }));
    }
  } else if (mention && versionProject) {
    const rest = query.slice(versionProject.length + 1);
    const list = versions[versionProject];
    empty = list ? tr("No matching versions or jobs in {name}.", { name: versionProject }) : tr("Loading versions…");
    matches = [
      ...(list ?? []).filter((v) => v.toLowerCase().includes(rest)).map((v): Mention => ({ kind: "version", key: `v:${versionProject}/${v}`, label: `${versionProject}-${v}`, value: v, extra: versionProject, detail: tr("version") })),
      ...jobs
        .filter((j) => j.project === versionProject && `${j.name} ${j.version}`.toLowerCase().includes(rest) && !draft.jobs?.some((t) => t.id === j.id))
        .map((j): Mention => ({ kind: "job", key: `j:${j.id}`, label: j.name, value: j.id, detail: `${msg(j.status)} · ${time(j.startedAt)}` })),
    ];
  } else if (mention) {
    matches = [
      ...projects.filter((p) => p.toLowerCase().includes(query)).map((p): Mention => ({ kind: "project", key: `p:${p}`, label: p, value: p, detail: tr("type - for versions") })),
      ...jobs
        .filter((j) => j.name.toLowerCase().includes(query) && !draft.jobs?.some((t) => t.id === j.id))
        .map((j): Mention => ({ kind: "job", key: `j:${j.id}`, label: j.name, value: j.id, detail: `${msg(j.status)} · ${time(j.startedAt)}` })),
      ...("db:".startsWith(query) ? [{ kind: "hint", key: "h:db", label: "db:", value: "db:", detail: tr("a saved database, to replicate its schema") } as Mention] : []),
    ];
  }
  matches = matches.slice(0, MAX_MATCHES);

  /** Looks for "@word" just before the cursor. An @ inside a word, as in an email, does not count. */
  function updateMention(box: HTMLTextAreaElement) {
    const before = box.value.slice(0, box.selectionStart);
    let query = /(?:^|\s)@([\w :/.-]{0,100})$/.exec(before)?.[1];
    // Text after a finished tag is not part of a new one.
    const current = drafts.current.get(draftKey) ?? draft;
    if (query !== undefined && tagTokens(current).some((t) => `@${query}`.startsWith(t) && `@${query}` !== t)) query = undefined;
    if (query === mention?.query && before.length === mention?.end) return;
    setMention(query === undefined ? null : { start: before.length - query.length - 1, end: before.length, query });
    setHighlighted(0);
  }

  /** Replaces the tag being typed with `text`, keeping the list open to pick the next level. */
  function drill(text: string) {
    const next = draft.text.slice(0, mention!.start) + `@${text}` + draft.text.slice(mention!.end);
    const end = mention!.start + text.length + 1;
    setDraft({ text: next });
    setMention({ start: mention!.start, end, query: text });
    setHighlighted(0);
    requestAnimationFrame(() => input.current?.setSelectionRange(end, end));
  }

  function tag(item: Mention) {
    if (item.kind === "hint") return drill("db:");
    if (item.kind === "connection") return drill(`${item.label}/`);
    // The tag stays in the text, highlighted; one project tag at a time replaces the earlier one.
    const token = item.kind === "project" ? `@${item.value}` : item.kind === "version" ? `@${item.extra}-${item.value}` : item.kind === "job" ? `@${item.label}` : `@db:${item.extra}`;
    const before = draft.text.slice(0, mention!.start);
    const after = draft.text.slice(mention!.end).replace(/^ /, "");
    let text = `${before}${token} ${after}`;
    const oldProject = draft.project ? `@${draft.project}${draft.version ? `-${draft.version}` : ""}` : "";
    if ((item.kind === "project" || item.kind === "version") && oldProject && oldProject !== token) text = text.split(oldProject).join("").replace(/^ +/, "");
    const cursor = text.indexOf(token) + token.length + 1;
    if (item.kind === "project") setDraft({ project: item.value, version: undefined, text });
    else if (item.kind === "version") setDraft({ project: item.extra, version: item.value, text });
    else if (item.kind === "job") {
      const kept = [...(draft.jobs ?? []), { id: item.value, name: item.label }].slice(-MAX_JOBS);
      setDraft(keepTyped({ ...draft, jobs: kept }, text));
    } else {
      setDraft({ text });
      void attachSchema(item.value, item.extra!);
    }
    setMention(null);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(cursor, cursor);
    });
  }

  /** @db:<connection>/<database>: the database's design (no rows) as a .sql attachment to replicate. */
  async function attachSchema(value: string, label: string) {
    const [connectionId, ...rest] = value.split("/");
    setError("");
    setBusy("reading");
    try {
      const current = drafts.current.get(draftKey)?.attachments ?? [];
      if (current.length >= MAX_FILES) throw new Error(tr("Add at most {n} files.", { n: MAX_FILES }));
      const { name, size, text: schema, truncated } = await getSchemaReference(connectionId, rest.join("/"));
      const typed = drafts.current.get(draftKey)?.text ?? "";
      // Only kept while its tag is still in the box.
      if (!typed.includes(`@db:${label}`)) return;
      setDraft({ attachments: [...current, { name, size, text: schema, truncated, tag: `db:${label}` }] });
    } catch (e) {
      setError(errorMessage(e));
      const typed = drafts.current.get(draftKey)?.text ?? "";
      setDraft({ text: typed.split(`@db:${label}`).join("").replace(/^ +/, "") }); // the tag could not be used
    } finally {
      setBusy(null);
    }
  }

  async function addFiles(files: File[]) {
    setError("");
    setBusy("reading");
    try {
      for (const file of files) {
        if ((drafts.current.get(draftKey)?.attachments.length ?? 0) >= MAX_FILES) throw new Error(tr("Add at most {n} files.", { n: MAX_FILES }));
        const attachment = await uploadAttachment(file);
        setDraft({ attachments: [...(drafts.current.get(draftKey)?.attachments ?? []), attachment] });
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const canSend = !disabled && !busy && (draft.text.trim() !== "" || draft.attachments.length > 0 || (draft.jobs?.length ?? 0) > 0);

  async function send() {
    if (!canSend) return;
    setError("");
    setBusy("sending");
    try {
      const tokens = tagTokens(draft);
      const text = withoutTags(draft.text, tokens);
      // A message of only tags, such as "@shop-v2", still needs some text.
      const fallback = draft.attachments.some((a) => a.tag) ? tr("Replicate the attached schema with realistic test data.") : draft.text.trim();
      // Tags stay where they were typed, so the sent message reads as written.
      const full = draft.text.trim();
      const replicate = draft.attachments.some((a) => a.tag);
      await onSend({ text: text ? full : draft.jobs?.length && !draft.project ? "" : replicate ? `${full} ${fallback}` : full, project: draft.project, version: draft.project ? draft.version : undefined, jobs: draft.jobs?.map((j) => j.id), attachments: draft.attachments.map(({ tag: _tag, ...a }) => a) });
      setDraft({ text: "", project: undefined, version: undefined, jobs: undefined, attachments: [] });
      setMention(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  function handleKey(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing) return;
    if (mention && matches.length > 0) {
      const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (move) {
        e.preventDefault();
        setHighlighted((highlighted + move + matches.length) % matches.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        tag(matches[highlighted] ?? matches[0]);
        return;
      }
    }
    if (e.key === "Escape") setMention(null);
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  }

  return (
    <>
    <form
      className={`composer ${disabled ? "locked" : ""}`}
      aria-busy={disabled}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      {mention && (matches.length > 0 || mention.query === "" || dbQuery !== undefined || !!versionProject) && (
        <ul className="mentions" id="mentions" role="listbox" aria-label={tr("Projects, versions, jobs and databases")}>
          {matches.map((m, i) => (
            // Mouse down, not click, so the text box keeps its focus.
            <li key={m.key} id={`mention-${i}`} role="option" aria-selected={i === highlighted} onMouseEnter={() => setHighlighted(i)} onMouseDown={(e) => { e.preventDefault(); tag(m); }}>
              <Icon name={m.kind === "job" ? "jobs" : m.kind === "connection" || m.kind === "database" || m.kind === "hint" ? "database" : m.kind === "version" ? "file" : "data"} /><span className="ellipsis" dir="ltr">{m.label}</span>
              {m.detail && <span className="mention-detail">{m.detail}</span>}
            </li>
          ))}
          {matches.length === 0 && <li className="hint">{empty}</li>}
        </ul>
      )}
      {error && <p className="error-text composer-error" role="alert">{msg(error)}</p>}
      {draft.attachments.some((a) => !a.tag) && (
        <div className="chips">
          {draft.attachments.map((a, i) => !a.tag && (
            <span className="chip" key={i}><Icon name="file" />{a.name}{a.truncated && <span className="muted">{tr("(only the first part fits)")}</span>}
              <button type="button" aria-label={tr("Remove {name}", { name: a.name })} onClick={() => setDraft({ attachments: draft.attachments.filter((_, j) => j !== i) })}><Icon name="close" /></button>
            </span>
          ))}
        </div>
      )}
      <div className="bar">
        <button type="button" className="round add" aria-label={tr("Add files")} title={tr("Add sql, json, csv, xlsx, txt or pdf files")} disabled={busy !== null} onClick={() => picker.current?.click()}>
          {busy === "reading" ? <span className="spinner" /> : <Icon name="plus" />}
        </button>
        <input ref={picker} type="file" hidden multiple accept={FILE_TYPES} onChange={(e) => { void addFiles([...e.target.files!]); e.target.value = ""; }} />
        <div className="input-wrap" dir={draft.text.trim() ? textFormat(draft.text).dir : dir}>
          {/* Same text as the box, with tags painted behind it: the box itself is see-through. */}
          <div ref={mirror} className="input-mirror" aria-hidden="true">
            {highlight(draft.text, tagTokens(draft)).map((p, k) => (p.tag ? <mark key={k}>{p.text}</mark> : <span key={k}>{p.text}</span>))}
            {"\u200b"}
          </div>
        <textarea
          ref={input}
          autoFocus
          rows={1}
          maxLength={20_000}
          aria-label={tr("Message")}
          aria-controls={mention ? "mentions" : undefined}
          aria-activedescendant={mention && matches.length > 0 ? `mention-${highlighted}` : undefined}
          placeholder={placeholder}
          value={draft.text}
          readOnly={busy === "sending"}
          onChange={(e) => { setDraft(keepTyped(drafts.current.get(draftKey) ?? draft, e.target.value)); updateMention(e.target); }}
          onClick={(e) => updateMention(e.currentTarget)}
          onBlur={() => setMention(null)}
          onKeyDown={handleKey}
          onScroll={(e) => mirror.current && (mirror.current.scrollTop = e.currentTarget.scrollTop)}
        />
        </div>
        <button className="round send" aria-label={tr(disabled ? "Wait for the reply to finish" : "Send")} title={disabled ? tr("Wait for the reply to finish") : undefined} disabled={!canSend}>
          {disabled ? <span className="spinner" /> : <Icon name="send" />}
        </button>
      </div>
    </form>
    </>
  );
}
