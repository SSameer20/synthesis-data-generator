"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { errorMessage, getDatabases, getProject, getSchemaReference, getTargets, uploadAttachment, type MessageInput, type Targets } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { useShell, type Draft } from "./app-shell";
import { Icon } from "./icons";

const FILE_TYPES = ".json,.csv,.xlsx,.sql,.txt,.pdf";
const MAX_FILES = 5;
const MAX_MATCHES = 8;
const MAX_JOBS = 3;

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
  disabled?: boolean;
  onSend: (message: MessageInput) => Promise<void>;
  handle?: RefObject<ComposerHandle | null>;
}

/** The message box. Typing @ opens the project list; + adds files. */
export function Composer({ draftKey, placeholder, disabled = false, onSend, handle }: Props) {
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
  let empty = "No projects or jobs yet.";
  if (mention && dbQuery !== undefined) {
    if (connectionPart === undefined) {
      empty = targets ? "No saved connections. Add one in Settings." : "Loading connections…";
      matches = (targets?.connections ?? [])
        .filter((c) => c.name.toLowerCase().includes(dbQuery.toLowerCase()))
        .map((c) => ({ kind: "connection", key: `c:${c.id}`, label: `db:${c.name}`, value: c.id, detail: `${c.dialect} · pick a database` }));
    } else if (!connection) {
      empty = targets ? `No connection named "${connectionPart}".` : "Loading connections…";
    } else {
      const list = databases[connection.id];
      const dbText = dbQuery.slice(dbQuery.indexOf("/") + 1).toLowerCase();
      empty = list === "error" ? "Cannot list databases on this connection." : list ? "No matching databases." : "Loading databases…";
      matches = (Array.isArray(list) ? list : [])
        .filter((d) => d.toLowerCase().includes(dbText))
        .map((d) => ({ kind: "database", key: `d:${connection.id}/${d}`, label: `db:${connection.name}/${d}`, value: `${connection.id}/${d}`, extra: `${connection.name}/${d}`, detail: "replicate schema" }));
    }
  } else if (mention && versionProject) {
    const rest = query.slice(versionProject.length + 1);
    const list = versions[versionProject];
    empty = list ? `No matching versions or jobs in ${versionProject}.` : "Loading versions…";
    matches = [
      ...(list ?? []).filter((v) => v.toLowerCase().includes(rest)).map((v): Mention => ({ kind: "version", key: `v:${versionProject}/${v}`, label: `${versionProject}-${v}`, value: v, extra: versionProject, detail: "version" })),
      ...jobs
        .filter((j) => j.project === versionProject && `${j.name} ${j.version}`.toLowerCase().includes(rest) && !draft.jobs?.some((t) => t.id === j.id))
        .map((j): Mention => ({ kind: "job", key: `j:${j.id}`, label: j.name, value: j.id, detail: `${j.status} · ${formatTime(j.startedAt)}` })),
    ];
  } else if (mention) {
    matches = [
      ...projects.filter((p) => p.toLowerCase().includes(query)).map((p): Mention => ({ kind: "project", key: `p:${p}`, label: p, value: p, detail: "type - for versions" })),
      ...jobs
        .filter((j) => j.name.toLowerCase().includes(query) && !draft.jobs?.some((t) => t.id === j.id))
        .map((j): Mention => ({ kind: "job", key: `j:${j.id}`, label: j.name, value: j.id, detail: `${j.status} · ${formatTime(j.startedAt)}` })),
      ...("db:".startsWith(query) ? [{ kind: "hint", key: "h:db", label: "db:", value: "db:", detail: "a saved database, to replicate its schema" } as Mention] : []),
    ];
  }
  matches = matches.slice(0, MAX_MATCHES);

  /** Looks for "@word" just before the cursor. An @ inside a word, as in an email, does not count. */
  function updateMention(box: HTMLTextAreaElement) {
    const before = box.value.slice(0, box.selectionStart);
    const query = /(?:^|\s)@([\w :/.-]{0,100})$/.exec(before)?.[1];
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
    const text = draft.text.slice(0, mention!.start) + draft.text.slice(mention!.end);
    if (item.kind === "project") setDraft({ project: item.value, version: undefined, text });
    else if (item.kind === "version") setDraft({ project: item.extra, version: item.value, text });
    else if (item.kind === "job") setDraft({ jobs: [...(draft.jobs ?? []), { id: item.value, name: item.label }].slice(-MAX_JOBS), text });
    else void attachSchema(item.value, item.extra!, text);
    setMention(null);
    input.current?.focus();
  }

  /** @db:<connection>/<database>: the database's design (no rows) as a .sql attachment to replicate. */
  async function attachSchema(value: string, label: string, text: string) {
    const [connectionId, ...rest] = value.split("/");
    setError("");
    setBusy("reading");
    try {
      const current = drafts.current.get(draftKey)?.attachments ?? [];
      if (current.length >= MAX_FILES) throw new Error(`Add at most ${MAX_FILES} files.`);
      const { name, size, text: schema, truncated } = await getSchemaReference(connectionId, rest.join("/"));
      setDraft({ attachments: [...current, { name, size, text: schema, truncated }], text: text.trim() ? text : `Replicate the schema of db:${label} with realistic test data.` });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function addFiles(files: File[]) {
    setError("");
    setBusy("reading");
    try {
      for (const file of files) {
        if ((drafts.current.get(draftKey)?.attachments.length ?? 0) >= MAX_FILES) throw new Error(`Add at most ${MAX_FILES} files.`);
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
      await onSend({ text: draft.text, project: draft.project, version: draft.project ? draft.version : undefined, jobs: draft.jobs?.map((j) => j.id), attachments: draft.attachments });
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
        <ul className="mentions" id="mentions" role="listbox" aria-label="Projects, versions, jobs and databases">
          {matches.map((m, i) => (
            // Mouse down, not click, so the text box keeps its focus.
            <li key={m.key} id={`mention-${i}`} role="option" aria-selected={i === highlighted} onMouseEnter={() => setHighlighted(i)} onMouseDown={(e) => { e.preventDefault(); tag(m); }}>
              <Icon name={m.kind === "job" ? "jobs" : m.kind === "connection" || m.kind === "database" || m.kind === "hint" ? "database" : m.kind === "version" ? "file" : "data"} /><span className="ellipsis">{m.label}</span>
              {m.detail && <span className="mention-detail">{m.detail}</span>}
            </li>
          ))}
          {matches.length === 0 && <li className="hint">{empty}</li>}
        </ul>
      )}
      {error && <p className="error-text composer-error" role="alert">{error}</p>}
      {(draft.project || draft.jobs?.length || draft.attachments.length > 0) && (
        <div className="chips">
          {draft.project && (
            <span className="chip project">@{draft.project}{draft.version && `-${draft.version}`}
              <button type="button" aria-label={`Remove ${draft.project}`} onClick={() => setDraft({ project: undefined, version: undefined })}><Icon name="close" /></button>
            </span>
          )}
          {draft.jobs?.map((j) => (
            <span className="chip job" key={j.id}><Icon name="jobs" />@{j.name}
              <button type="button" aria-label={`Remove ${j.name}`} onClick={() => setDraft({ jobs: draft.jobs!.filter((t) => t.id !== j.id) })}><Icon name="close" /></button>
            </span>
          ))}
          {draft.attachments.map((a, i) => (
            <span className="chip" key={i}><Icon name="file" />{a.name}{a.truncated && <span className="muted">(only the first part fits)</span>}
              <button type="button" aria-label={`Remove ${a.name}`} onClick={() => setDraft({ attachments: draft.attachments.filter((_, j) => j !== i) })}><Icon name="close" /></button>
            </span>
          ))}
        </div>
      )}
      <div className="bar">
        <button type="button" className="round add" aria-label="Add files" title="Add sql, json, csv, xlsx, txt or pdf files" disabled={busy !== null} onClick={() => picker.current?.click()}>
          {busy === "reading" ? <span className="spinner" /> : <Icon name="plus" />}
        </button>
        <input ref={picker} type="file" hidden multiple accept={FILE_TYPES} onChange={(e) => { void addFiles([...e.target.files!]); e.target.value = ""; }} />
        <textarea
          ref={input}
          autoFocus
          rows={1}
          maxLength={10_000}
          aria-label="Message"
          aria-controls={mention ? "mentions" : undefined}
          aria-activedescendant={mention && matches.length > 0 ? `mention-${highlighted}` : undefined}
          placeholder={placeholder}
          value={draft.text}
          readOnly={busy === "sending"}
          onChange={(e) => { setDraft({ text: e.target.value }); updateMention(e.target); }}
          onClick={(e) => updateMention(e.currentTarget)}
          onBlur={() => setMention(null)}
          onKeyDown={handleKey}
        />
        <button className="round send" aria-label={disabled ? "Wait for the reply to finish" : "Send"} title={disabled ? "Wait for the reply to finish" : undefined} disabled={!canSend}>
          {disabled ? <span className="spinner" /> : <Icon name="send" />}
        </button>
      </div>
    </form>
    </>
  );
}
