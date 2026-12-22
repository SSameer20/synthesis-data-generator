"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, filePage, getConversation, sendEmail, sendMessage, type Activity, type AssistantMessage, type Conversation, type Email, type MessageInput, type UserMessage } from "@/lib/api";
import { formatDuration } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { CHAT_TEXT, textFormat } from "@/lib/language";
import { useShell } from "./app-shell";
import { CodeBlock } from "./code-block";
import { Composer } from "./composer";
import { Diagram } from "./diagram";
import { Icon, Logo } from "./icons";
import { chatNames, InlineCode, isDistinct, KeyNames } from "./inline-code";
import { QuestionPicker } from "./question-picker";

const POLL_MS = 1000;
const JOB_BADGE = { queued: "", generating: "blue", generated: "green", failed: "red" } as const;

/** Replies whose data the user does not want in a database. Asked once per result, also after a reload. */
const DECLINED_KEY = "declined-inserts";
const MAX_DECLINED = 200;
/** Typed answers to the insert question. Anything longer is a normal message. */
const TYPED_YES = /^\s*(yes|yeah|yep|ok|okay|sure|insert it|yes,? insert it|نعم|أجل|حسنا|حسنًا)[\s.!]*$/i;
const TYPED_NO = /^\s*(no|nope|no,? thanks|لا|لا شكرا|لا شكرًا)[\s.!]*$/i;

function readDeclined(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(DECLINED_KEY) ?? "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return []; // storage is blocked or was edited
  }
}

export function Chat({ id }: { id: string }) {
  const { language: page, tr, msg } = useI18n();
  const { refresh, renames, projects, jobs, projectActions } = useShell();
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [error, setError] = useState("");
  const [declined, setDeclined] = useState<string[]>([]);
  const end = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      setConversation(await getConversation(id));
      setError("");
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load, renames]);

  useEffect(() => setDeclined(readDeclined()), []);

  const last = conversation?.messages.at(-1) as AssistantMessage | undefined;
  const running = last?.status === "running";

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(load, POLL_MS);
    return () => {
      clearInterval(timer);
      void refresh(); // new files and status
    };
  }, [running, load, refresh]);

  // Follow new messages and results, but not every poll, so reading back is possible.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" }); // returns a promise in new browsers, so not an arrow expression
  }, [last?.id, last?.status]);

  async function send(message: MessageInput) {
    setConversation(await sendMessage(message, id));
    void refresh();
  }

  // The page language decides the sides and the labels, so replies always start next to their icon. A text only sets its own direction.
  const t = CHAT_TEXT[page];
  // In the language of the chat, as the reply follows it.
  const decide = () => send({ text: CHAT_TEXT[last?.language ?? "en"].decideMessage, attachments: [] });
  // The schema and the sample are for the user to judge.
  const canDecide = !last?.guide || last.guide === "rows";
  const questions = last?.status === "needs_input" ? last.questions ?? [] : [];

  // After new data: straight on to the export, unless it was exported or declined before.
  const result = last?.status === "done" ? last.result : undefined;
  const askInsert = result && !declined.includes(last!.id) && !jobs.some((j) => j.project === result.project && j.version === result.version);
  const yes = tr("Yes, insert it");

  function declineInsert() {
    const next = [...readDeclined(), last!.id].slice(-MAX_DECLINED);
    setDeclined(next);
    try {
      localStorage.setItem(DECLINED_KEY, JSON.stringify(next));
    } catch {
      // Only this page remembers it then.
    }
  }

  async function answerInsert(answer: string) {
    if (answer === yes) projectActions.export(result!.project, result!.version);
    else declineInsert();
  }

  const names = [...(conversation ? chatNames(conversation) : []), ...[...projects, ...jobs.map((j) => j.name)].filter(isDistinct)];

  return (
    <KeyNames names={names}>
    <section className="chat">
      <div className="chat-scroll">
        <div className="messages">
          {error && <p className="notice error">{msg(error)}</p>}
          {conversation?.messages.map((m) =>
            m.role === "user" ? (
              <UserBubble key={m.id} message={m} />
            ) : (
              <Reply key={m.id} chat={id} message={m} onDecide={m === last && canDecide && questions.length === 0 ? decide : undefined} />
            ),
          )}
          <div ref={end} />
        </div>
      </div>
      <div className="chat-bottom">
      {questions.length > 0 && (
        <QuestionPicker key={last!.id} language={page} questions={questions} disabled={running} onAnswer={(text) => send({ text, attachments: [] })} onDecide={canDecide ? decide : undefined} />
      )}
      {askInsert && (
        <QuestionPicker key={last!.id} language={page} questions={[{ question: tr("Should I insert this data into a database?"), options: [yes, tr("No")] }]} onAnswer={answerInsert} onHide={declineInsert} />
      )}
      {conversation && (
        <Composer
          draftKey={id}
          dir={t.dir}
          disabled={running}
          placeholder={running ? t.working : last?.status === "needs_input" ? t.answer : t.change(conversation.project)}
          onSend={async (message) => {
            if (askInsert && !message.attachments.length && TYPED_YES.test(message.text)) return answerInsert(yes);
            if (askInsert && !message.attachments.length && TYPED_NO.test(message.text)) return declineInsert();
            await send(message);
          }}
        />
      )}
      </div>
    </section>
    </KeyNames>
  );
}

/** The text split at the given tags, longest first so "@shop-v2" wins over "@shop". */
function splitTags(text: string, tags: string[]): { text: string; tag: boolean }[] {
  if (!tags.length) return [{ text, tag: false }];
  const escaped = [...tags].sort((a, b) => b.length - a.length).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return text.split(new RegExp(`(${escaped.join("|")})`)).filter(Boolean).map((part) => ({ text: part, tag: tags.includes(part) }));
}

function UserBubble({ message }: { message: UserMessage }) {
  const { tr, time } = useI18n();
  const text = message.text ?? "";
  const projectTag = message.project ? `@${message.project}${message.version ? `-${message.version}` : ""}` : "";
  // Tags typed in the text show in place; older messages, sent without them, keep the chip row.
  const showProject = !!projectTag && !text.includes(projectTag);
  const otherJobs = message.jobs?.filter((j) => !text.includes(`@${j.name}`)) ?? [];
  const inline = [...(projectTag && !showProject ? [projectTag] : []), ...(message.jobs ?? []).map((j) => `@${j.name}`).filter((t) => text.includes(t))];
  return (
    <article className="user-message" aria-label={tr("You")}>
      <div className="bubble">
        {(showProject || otherJobs.length > 0 || message.attachments.length > 0) && (
          <div className="chips">
            {showProject && <span className="chip project">{projectTag}</span>}
            {otherJobs.map((j) => <Link key={j.id} href={`/exports/${j.id}`} className="chip job"><Icon name="jobs" />@{j.name}</Link>)}
            {message.attachments.map((a, i) => <span className="chip" key={i}><Icon name="file" />{a.name}</span>)}
          </div>
        )}
        {message.text && (
          <div {...textFormat(message.text)}>
            {splitTags(message.text, inline).map((part, i) => {
              if (!part.tag) return <InlineCode key={i} text={part.text} />;
              const job = message.jobs?.find((j) => `@${j.name}` === part.text);
              return job
                ? <Link key={i} href={`/exports/${job.id}`} className="inline-tag job" dir="ltr">{part.text}</Link>
                : <span key={i} className="inline-tag" dir="ltr">{part.text}</span>;
            })}
          </div>
        )}
      </div>
      <time className="muted" dir="auto" dateTime={message.time}>{time(message.time)}</time>
    </article>
  );
}

function Reply({ chat, message, onDecide }: { chat: string; message: AssistantMessage; onDecide?: () => Promise<void> }) {
  const { language: page, tr, msg, time } = useI18n();
  const { status, result, project, activity } = message;
  const [error, setError] = useState("");
  const tokens = activity.reduce((sum, a) => sum + (a.tokens ?? 0), 0);
  const language = message.language ?? "en";
  const t = CHAT_TEXT[language];
  const failed = status === "failed" || status === "rejected";

  return (
    <article className="reply" aria-label="Synthesis">
      <span className="brand-mark"><Logo /></span>
      <div className="reply-body">
        <div aria-live="polite" lang={language} dir={t.dir}>
          {status === "running" && <p className="working"><span className="spinner" />{t.steps[message.step]}</p>}
          {message.text && <ReplyText text={message.text} failed={failed} />}
          {message.jobs && message.jobs.length > 1 && (
            <ol className="jobs-status">
              {message.jobs.map((j) => (
                <li key={j.index}>
                  <span className={`badge ${JOB_BADGE[j.status]}`}>{t.jobStatus[j.status]}</span>
                  <bdi>{t.job(j.index, j.rows)}</bdi>
                  {j.status === "generating" && <span className="spinner" />}
                </li>
              ))}
            </ol>
          )}
          {result && <p>{status === "partial" ? <>{t.partial} <bdi dir="ltr"><InlineCode text={result.errors[0]} /></bdi></> : <InlineCode text={t.created(`${project} ${result.version}`)} />}</p>}
        </div>
        {result && (
          <ul className="result">
            {result.tables.map((table) => (
              <li key={table.name}>
                <Link href={filePage(`${project}/${result.version}/${table.name}.csv`)}>
                  <bdi>{table.name}</bdi><bdi className="muted">{t.rows(table.writtenRows)}</bdi>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {message.emails?.length ? <EmailList chat={chat} messageId={message.id} emails={message.emails} /> : null}
        {message.sql && <CodeBlock code={message.sql} language="sql" />}
        {message.diagram && <div className="reply-diagram" dir="ltr"><Diagram code={message.diagram} /></div>}
        {message.records?.map((r) => (
          <div className="records" key={r.table}>
            <p className="records-title"><Icon name="table" /><bdi>{r.table}</bdi><span className="muted"> · <bdi>{t.rowsOf(r.rows.length, r.matched)}</bdi></span></p>
            <div className="records-scroll" dir="ltr">
              <table>
                <thead><tr>{r.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
                <tbody>{r.rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody>
              </table>
            </div>
          </div>
        ))}
        {status === "needs_input" && onDecide && (
          <button className="button" onClick={() => onDecide().catch((e) => setError(errorMessage(e)))}>{t.decide}</button>
        )}
        {error && <p className="error-text">{msg(error)}</p>}
        {activity.length > 0 && (
          <details className="activity">
            <summary>
              <Icon name="chevron" className="chevron" />
              <span>{tr("{steps} steps, {tokens} tokens", { steps: activity.length, tokens: tokens.toLocaleString("en") })}{message.finishedAt && CHAT_TEXT[page].comma}</span>
              {message.finishedAt && <bdi>{formatDuration(Date.parse(message.finishedAt) - Date.parse(message.time))}</bdi>}
            </summary>
            <ol dir="ltr">{activity.map((a, i) => <ActivityRow key={i} activity={a} />)}</ol>
            <Link href={filePage(`${project}/logs.jsonl`)}>{tr("Open full log")}</Link>
          </details>
        )}
        <time className="muted" dir="auto" dateTime={message.time}>{time(message.finishedAt ?? message.time)}</time>
      </div>
    </article>
  );
}

/** Code between ``` fences becomes a code block. */
function ReplyText({ text, failed }: { text: string; failed: boolean }) {
  // Two capture groups: text, language, code, text and so on.
  const parts = text.split(/```(\w*)[^\S\n]*\n([\s\S]*?)```/);
  return parts.map((part, i) =>
    i % 3 === 2 ? <CodeBlock key={i} code={part.trimEnd()} language={parts[i - 1]} />
    : i % 3 === 0 && part.trim() ? <p key={i} {...textFormat(part)} className={failed ? "error-text" : ""}><InlineCode text={parts.length > 1 ? part.trim() : part} /></p>
    : null,
  );
}

function ActivityRow({ activity: a }: { activity: Activity }) {
  return (
    <li>
      <span className={`badge ${a.error ? "red" : a.tool ? "green" : "accent"}`}>{a.tool ?? "llm"}</span>
      <span className="activity-text">
        {a.event} <span className="muted">by {a.agent}</span>
        {a.params && <code>{JSON.stringify(a.params)}</code>}
        {a.error && <span className="error-text">{a.error}</span>}
      </span>
      <span className="muted">{a.tokens ? `${a.tokens.toLocaleString("en")} tokens` : ""}</span>
      <span className="muted">{a.durationMs !== undefined && formatDuration(a.durationMs)}</span>
    </li>
  );
}

/** The emails of a reply. Several sendable drafts get one Send all button. */
function EmailList({ chat, messageId, emails: saved }: { chat: string; messageId: string; emails: Email[] }) {
  const { tr, msg } = useI18n();
  const [emails, setEmails] = useState(saved);
  const [busy, setBusy] = useState<Set<number>>(new Set());
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  const canSend = (e: Email) => e.status === "draft" && !!e.draftId && e.to.length + (e.cc?.length ?? 0) > 0;
  const sendable = emails.flatMap((e, i) => (canSend(e) ? [i] : []));

  async function sendOne(i: number) {
    setBusy((b) => new Set(b).add(i));
    try {
      const sent = await sendEmail(chat, messageId, i);
      setEmails((list) => list.map((e, j) => (j === i ? sent : e)));
    } finally {
      setBusy((b) => {
        const next = new Set(b);
        next.delete(i);
        return next;
      });
    }
  }

  async function sendAll() {
    setAsking(false);
    setError("");
    // One after another, so a failure stops the rest and is easy to see.
    for (const i of sendable) {
      try {
        await sendOne(i);
      } catch (e) {
        setError(errorMessage(e));
        return;
      }
    }
  }

  return (
    <div className="email-list">
      {sendable.length > 1 && (
        <div className="email-list-bar">
          {asking ? (
            <>
              <span>{tr("Send all {n} drafts now?", { n: sendable.length })}</span>
              <span className="email-actions">
                <button type="button" className="button" onClick={() => setAsking(false)}>{tr("Cancel")}</button>
                <button type="button" className="button primary" autoFocus onClick={sendAll}>{tr("Send now")}</button>
              </span>
            </>
          ) : (
            <>
              <span className="muted">{tr("{n} drafts ready to send", { n: sendable.length })}</span>
              <button type="button" className="button primary email-send" disabled={busy.size > 0} onClick={() => setAsking(true)}>{tr(busy.size ? "Sending" : "Send all")}<Icon name="send" /></button>
            </>
          )}
        </div>
      )}
      {error && <p className="error-text" role="alert">{msg(error)}</p>}
      {emails.map((email, i) => <EmailCard key={i} email={email} sending={busy.has(i)} onSend={canSend(email) ? () => sendOne(i) : undefined} />)}
    </div>
  );
}

/** An email a connected tool wrote, laid out like the mail itself. */
function EmailCard({ email, sending: busy, onSend }: { email: Email; sending: boolean; onSend?: () => Promise<void> }) {
  const { tr, msg } = useI18n();
  const [copied, setCopied] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  const draft = email.status === "draft";
  const sending: "ask" | "busy" | null = busy ? "busy" : asking ? "ask" : null;
  const setSending = (value: "ask" | null) => setAsking(value === "ask");
  async function send() {
    setAsking(false);
    setError("");
    try {
      await onSend?.();
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  async function copy() {
    await navigator.clipboard.writeText(`${email.subject}\n\n${email.body.replace(/\*\*/g, "")}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }
  return (
    <article className={`email-card ${email.status}`} dir="ltr" aria-label={tr(draft ? "Email draft" : "Sent email")}>
      <header className="email-bar">
        <span className="email-status"><Icon name="mail" />{tr(draft ? "Draft saved in Gmail" : "Sent from Gmail")}</span>
        <span className="email-actions">
          <button type="button" className="icon-button" title={tr(copied ? "Copied" : "Copy")} aria-label={tr(copied ? "Copied" : "Copy")} onClick={copy}><Icon name={copied ? "check" : "copy"} /></button>
          {email.url && <a href={email.url} target="_blank" rel="noreferrer" className="button email-open">{tr(draft ? "Open draft" : "Open in Gmail")}<Icon name="arrow" /></a>}
          {draft && onSend && sending !== "ask" && (
            <button type="button" className="button primary email-send" disabled={sending === "busy"} onClick={() => setSending("ask")}>{tr(sending === "busy" ? "Sending" : "Send")}<Icon name="send" /></button>
          )}
        </span>
      </header>
      {sending === "ask" && (
        <div className="email-confirm" role="alertdialog" aria-label={tr("Send this email?")}>
          <span>{tr("Send this email to {to} now?", { to: email.to.join(", ") })}</span>
          <span className="email-actions">
            <button type="button" className="button" onClick={() => setSending(null)}>{tr("Cancel")}</button>
            <button type="button" className="button primary" autoFocus onClick={send}>{tr("Send now")}</button>
          </span>
        </div>
      )}
      {error && <p className="email-error error-text" role="alert">{msg(error)}</p>}
      <div className="email-head">
        <h3 className="email-subject" dir="auto">{email.subject || tr("(no subject)")}</h3>
        <div className="email-people">
          {email.to.length ? <People label={tr("To")} people={email.to} /> : <p className="muted email-missing">{tr("No recipient yet: add one in Gmail before sending.")}</p>}
          {email.cc?.length ? <People label={tr("Cc")} people={email.cc} /> : null}
        </div>
      </div>
      <div className="email-body" dir="auto">
        {email.body.split(/\n{2,}/).map((block, i) => <p key={i}><EmailText text={block} /></p>)}
      </div>
      {email.attachments.length > 0 && (
        <footer className="email-files">
          <p className="email-files-title"><Icon name="clip" />{tr(email.attachments.length === 1 ? "1 attachment" : "{n} attachments", { n: email.attachments.length })}</p>
          <ul>
            {email.attachments.map((name, i) => {
              const type = /\.(\w+)$/.exec(name)?.[1]?.toUpperCase() ?? "FILE";
              return (
                <li key={i} className="email-file">
                  <span className={`file-badge ${type.toLowerCase()}`}>{type}</span>
                  <span className="email-file-name"><bdi className="ellipsis">{name}</bdi><span className="muted">{type === "PDF" ? tr("PDF report") : tr("Attachment")}</span></span>
                </li>
              );
            })}
          </ul>
        </footer>
      )}
    </article>
  );
}

function People({ label, people }: { label: string; people: string[] }) {
  return (
    <div className="email-row">
      <span className="email-label">{label}</span>
      <ul>
        {people.map((p) => (
          <li key={p} className="person"><span className="avatar" aria-hidden="true">{p.trim()[0]?.toUpperCase()}</span><bdi>{p}</bdi></li>
        ))}
      </ul>
    </div>
  );
}

/** Email text: **bold** only, as the mail shows it; names are not styled as code here. */
function EmailText({ text }: { text: string }) {
  return text.split(/\*\*(?=\S)([^*\n]+?)(?<=\S)\*\*/).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part));
}
