"use client";

import { useState } from "react";
import { errorMessage, type Language, type Question } from "@/lib/api";
import { CHAT_TEXT, textFormat } from "@/lib/language";
import { useI18n } from "@/lib/i18n";
import { Icon } from "./icons";
import { InlineCode } from "./inline-code";

interface Props {
  questions: Question[];
  /** Of the labels; each question keeps its own direction. */
  language: Language;
  disabled?: boolean;
  /** Sends the answers as the next message. */
  onAnswer: (text: string) => Promise<void>;
  /** Left out when only the user can answer. */
  onDecide?: () => Promise<void>;
  /** Called when the questions are closed without an answer. */
  onHide?: () => void;
}

const letter = (i: number) => String.fromCharCode(65 + i);

/**
 * Clarifying questions in a popup above the message box. Options are lettered A, B, C; the last row of
 * each question takes an answer of the user's own. One answer per question; the last one sends them all.
 */
export function QuestionPicker({ questions, language, disabled = false, onAnswer, onDecide, onHide }: Props) {
  const [answers, setAnswers] = useState<(string | undefined)[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [hidden, setHidden] = useState(false);
  const [typed, setTyped] = useState<string[]>([]);
  const { msg } = useI18n();
  if (hidden) return null;
  const t = CHAT_TEXT[language];

  async function submit(work: () => Promise<void>) {
    setSending(true);
    setError("");
    try {
      await work();
      setAnswers([]);
      setTyped([]); // when the questions stay, as after a cancelled dialog, they can be answered again
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSending(false);
    }
  }

  function pick(index: number, option: string, toggle = true) {
    const next = [...answers];
    next[index] = toggle && next[index] === option ? undefined : option;
    setAnswers(next);
    if (questions.every((_, i) => next[i] !== undefined)) {
      const text = questions.length === 1 ? next[0]! : questions.map((q, i) => `${q.question} ${next[i]}`).join("\n");
      void submit(() => onAnswer(text));
    }
  }

  const locked = disabled || sending;

  return (
    <section className="questions popup" role="dialog" lang={language} dir={t.dir} aria-label={t.questions}>
      <header>
        <span><Icon name="question" /> {questions.length === 1 ? t.pickOne : t.pickMany(questions.length)}</span>
        <button type="button" className="icon-button" aria-label={t.hide} title={t.hide} onClick={() => { setHidden(true); onHide?.(); }}><Icon name="close" /></button>
      </header>
      {questions.map((q, i) => {
        const own = typed[i] ?? "";
        const ownPicked = answers[i] !== undefined && !q.options.includes(answers[i]!);
        const useOwn = () => own.trim() && pick(i, own.trim(), false);
        return (
          <fieldset key={i} disabled={locked}>
            <legend {...textFormat(q.question)}>{questions.length > 1 && <span className="muted">{i + 1}. </span>}<InlineCode text={q.question} /></legend>
            <div className="options">
              {q.options.map((option, j) => (
                <button type="button" key={option} className="option" aria-pressed={answers[i] === option} onClick={() => pick(i, option)}>
                  <span className="option-letter" aria-hidden>{letter(j)}</span>
                  <bdi><InlineCode text={option} /></bdi>
                </button>
              ))}
              <form className={`option own${ownPicked ? " picked" : ""}`} onSubmit={(e) => { e.preventDefault(); useOwn(); }}>
                <span className="option-letter" aria-hidden>{letter(q.options.length)}</span>
                <input
                  value={own}
                  dir="auto"
                  placeholder={t.ownAnswer}
                  aria-label={t.ownAnswer}
                  onChange={(e) => setTyped((all) => Object.assign([...all], { [i]: e.target.value }))}
                />
                <button type="submit" className="text-button" disabled={!own.trim()}>{t.use}</button>
              </form>
            </div>
          </fieldset>
        );
      })}
      <footer>
        {sending ? <span className="muted"><span className="spinner" /> {t.sending}</span> : <span className="muted">{t.answered(answers.filter(Boolean).length, questions.length)}</span>}
        {onDecide && <button type="button" className="text-button" disabled={locked} onClick={() => void submit(onDecide)}>{t.decide}</button>}
      </footer>
      {error && <p className="error-text" role="alert">{msg(error)}</p>}
    </section>
  );
}
