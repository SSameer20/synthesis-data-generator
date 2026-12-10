"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { errorMessage, uploadAttachment, type MessageInput } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { useShell, type Draft } from "./app-shell";
import { Icon } from "./icons";
import { SchemaDialog } from "./schema-dialog";

const FILE_TYPES = ".json,.csv,.xlsx,.sql,.txt,.pdf";
const MAX_FILES = 5;
const MAX_MATCHES = 8;
const MAX_JOBS = 3;

interface Mention {
  kind: "project" | "job";
  key: string;
  label: string;
  /** Project name or job id. */
  value: string;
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
  const [schemaOpen, setSchemaOpen] = useState(false);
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

  // Projects first, then export jobs; both are tagged with @.
  const query = mention?.query.toLowerCase() ?? "";
  const matches: Mention[] = mention
    ? [
        ...projects.filter((p) => p.toLowerCase().includes(query)).map((p): Mention => ({ kind: "project", key: `p:${p}`, label: p, value: p })),
        ...jobs
          .filter((j) => j.name.toLowerCase().includes(query) && !draft.jobs?.some((t) => t.id === j.id))
          .map((j): Mention => ({ kind: "job", key: `j:${j.id}`, label: j.name, value: j.id, detail: `${j.status} · ${formatTime(j.startedAt)}` })),
      ].slice(0, MAX_MATCHES)
    : [];

  /** Looks for "@word" just before the cursor. An @ inside a word, as in an email, does not count. */
  function updateMention(box: HTMLTextAreaElement) {
    const before = box.value.slice(0, box.selectionStart);
    const query = /(?:^|\s)@([\w -]{0,64})$/.exec(before)?.[1];
    if (query === mention?.query && before.length === mention?.end) return;
    setMention(query === undefined ? null : { start: before.length - query.length - 1, end: before.length, query });
    setHighlighted(0);
  }

  function tag(item: Mention) {
    const text = draft.text.slice(0, mention!.start) + draft.text.slice(mention!.end);
    if (item.kind === "project") setDraft({ project: item.value, text });
    else setDraft({ jobs: [...(draft.jobs ?? []), { id: item.value, name: item.label }].slice(-MAX_JOBS), text });
    setMention(null);
    input.current?.focus();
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
      await onSend({ text: draft.text, project: draft.project, jobs: draft.jobs?.map((j) => j.id), attachments: draft.attachments });
      setDraft({ text: "", project: undefined, jobs: undefined, attachments: [] });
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
      {mention && (matches.length > 0 || mention.query === "") && (
        <ul className="mentions" id="mentions" role="listbox" aria-label="Projects and jobs">
          {matches.map((m, i) => (
            // Mouse down, not click, so the text box keeps its focus.
            <li key={m.key} id={`mention-${i}`} role="option" aria-selected={i === highlighted} onMouseEnter={() => setHighlighted(i)} onMouseDown={(e) => { e.preventDefault(); tag(m); }}>
              <Icon name={m.kind === "project" ? "data" : "jobs"} /><span className="ellipsis">{m.label}</span>
              {m.detail && <span className="mention-detail">{m.detail}</span>}
            </li>
          ))}
          {matches.length === 0 && <li className="hint">No projects or jobs yet.</li>}
        </ul>
      )}
      {error && <p className="error-text composer-error" role="alert">{error}</p>}
      {(draft.project || draft.jobs?.length || draft.attachments.length > 0) && (
        <div className="chips">
          {draft.project && (
            <span className="chip project">@{draft.project}
              <button type="button" aria-label={`Remove ${draft.project}`} onClick={() => setDraft({ project: undefined })}><Icon name="close" /></button>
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
        <button type="button" className="round add" aria-label="Schema from a database" title="Replicate the schema of a saved database (no rows are read)" disabled={busy !== null} onClick={() => setSchemaOpen(true)}>
          <Icon name="database" />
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
    {schemaOpen && (
      <SchemaDialog
        onClose={() => setSchemaOpen(false)}
        onAttach={(attachment) => {
          const current = drafts.current.get(draftKey)?.attachments ?? [];
          if (current.length >= MAX_FILES) setError(`Add at most ${MAX_FILES} files.`);
          else setDraft({ attachments: [...current, attachment], text: draft.text || "Replicate this schema with realistic test data." });
        }}
      />
    )}
    </>
  );
}
