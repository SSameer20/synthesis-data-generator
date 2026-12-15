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

/** Clarifying questions above the message box. One click per question; the last answer sends them all. */
export function QuestionPicker({ questions, language, disabled = false, onAnswer, onDecide, onHide }: Props) {
  const [answers, setAnswers] = useState<(string | undefined)[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [hidden, setHidden] = useState(false);
  const { msg } = useI18n();
  if (hidden) return null;
  const t = CHAT_TEXT[language];

  async function submit(work: () => Promise<void>) {
    setSending(true);
    setError("");
    try {
      await work();
      setAnswers([]); // when the questions stay, as after a cancelled dialog, they can be answered again
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSending(false);
    }
  }

  function pick(index: number, option: string) {
    const next = [...answers];
    next[index] = next[index] === option ? undefined : option;
    setAnswers(next);
    if (questions.every((_, i) => next[i] !== undefined)) {
      const text = questions.length === 1 ? next[0]! : questions.map((q, i) => `${q.question} ${next[i]}`).join("\n");
      void submit(() => onAnswer(text));
    }
  }

  const locked = disabled || sending;

  return (
    <section className="questions" lang={language} dir={t.dir} aria-label={t.questions}>
      <header>
        <span>{questions.length === 1 ? t.pickOne : t.pickMany(questions.length)}</span>
        <button type="button" className="icon-button" aria-label={t.hide} title={t.hide} onClick={() => { setHidden(true); onHide?.(); }}><Icon name="close" /></button>
      </header>
      {questions.map((q, i) => (
        <fieldset key={i} disabled={locked}>
          <legend {...textFormat(q.question)}><InlineCode text={q.question} /></legend>
          <div className="options">
            {q.options.map((option) => (
              <button type="button" key={option} className="option" aria-pressed={answers[i] === option} onClick={() => pick(i, option)}>
                <bdi><InlineCode text={option} /></bdi>
              </button>
            ))}
          </div>
        </fieldset>
      ))}
      <footer>
        {sending ? <span className="muted"><span className="spinner" /> {t.sending}</span> : <span className="muted">{t.answered(answers.filter(Boolean).length, questions.length)}</span>}
        {onDecide && <button type="button" className="text-button" disabled={locked} onClick={() => void submit(onDecide)}>{t.decide}</button>}
      </footer>
      {error && <p className="error-text" role="alert">{msg(error)}</p>}
    </section>
  );
}
