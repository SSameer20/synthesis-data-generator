"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { errorMessage, uploadAttachment, type MessageInput } from "@/lib/api";
import { useShell, type Draft } from "./app-shell";
import { Icon } from "./icons";

const FILE_TYPES = ".json,.csv,.xlsx,.txt,.pdf";
const MAX_FILES = 5;
const MAX_MATCHES = 8;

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
  const { projects, drafts, renames } = useShell();
  const [draft, setDraftState] = useState<Draft>(() => drafts.current.get(draftKey) ?? { text: "", attachments: [] });
  const [mention, setMention] = useState<{ start: number; end: number; query: string } | null>(null);
  const [highlighted, setHighlighted] = useState(0);
  const [busy, setBusy] = useState<"sending" | "reading" | null>(null);
  const [error, setError] = useState("");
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

  const matches = mention ? projects.filter((p) => p.toLowerCase().includes(mention.query.toLowerCase())).slice(0, MAX_MATCHES) : [];

  /** Looks for "@word" just before the cursor. An @ inside a word, as in an email, does not count. */
  function updateMention(box: HTMLTextAreaElement) {
    const before = box.value.slice(0, box.selectionStart);
    const query = /(?:^|\s)@([\w -]{0,64})$/.exec(before)?.[1];
    if (query === mention?.query && before.length === mention?.end) return;
    setMention(query === undefined ? null : { start: before.length - query.length - 1, end: before.length, query });
    setHighlighted(0);
  }

  function tag(project: string) {
    setDraft({ project, text: draft.text.slice(0, mention!.start) + draft.text.slice(mention!.end) });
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

  const canSend = !disabled && !busy && (draft.text.trim() !== "" || draft.attachments.length > 0);

  async function send() {
    if (!canSend) return;
    setError("");
    setBusy("sending");
    try {
      await onSend(draft);
      setDraft({ text: "", project: undefined, attachments: [] });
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
    <form
      className={`composer ${disabled ? "locked" : ""}`}
      aria-busy={disabled}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      {mention && (matches.length > 0 || mention.query === "") && (
        <ul className="mentions" id="mentions" role="listbox" aria-label="Projects">
          {matches.map((p, i) => (
            // Mouse down, not click, so the text box keeps its focus.
            <li key={p} id={`mention-${i}`} role="option" aria-selected={i === highlighted} onMouseEnter={() => setHighlighted(i)} onMouseDown={(e) => { e.preventDefault(); tag(p); }}>
              <Icon name="data" /><span className="ellipsis">{p}</span>
            </li>
          ))}
          {matches.length === 0 && <li className="hint">No projects yet.</li>}
        </ul>
      )}
      {error && <p className="error-text composer-error" role="alert">{error}</p>}
      {(draft.project || draft.attachments.length > 0) && (
        <div className="chips">
          {draft.project && (
            <span className="chip project">@{draft.project}
              <button type="button" aria-label={`Remove ${draft.project}`} onClick={() => setDraft({ project: undefined })}><Icon name="close" /></button>
            </span>
          )}
          {draft.attachments.map((a, i) => (
            <span className="chip" key={i}><Icon name="file" />{a.name}{a.truncated && <span className="muted">(only the first part fits)</span>}
              <button type="button" aria-label={`Remove ${a.name}`} onClick={() => setDraft({ attachments: draft.attachments.filter((_, j) => j !== i) })}><Icon name="close" /></button>
            </span>
          ))}
        </div>
      )}
      <div className="bar">
        <button type="button" className="round add" aria-label="Add files" title="Add json, csv, xlsx, txt or pdf files" disabled={busy !== null} onClick={() => picker.current?.click()}>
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
  );
}
