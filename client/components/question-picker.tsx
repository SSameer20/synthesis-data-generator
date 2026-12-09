"use client";

import { useState } from "react";
import { errorMessage, type Question } from "@/lib/api";
import { Icon } from "./icons";

interface Props {
  questions: Question[];
  disabled?: boolean;
  /** Sends the answers as the next message. */
  onAnswer: (text: string) => Promise<void>;
  onDecide: () => Promise<void>;
}

/** Clarifying questions above the message box. One click per question; the last answer sends them all. */
export function QuestionPicker({ questions, disabled = false, onAnswer, onDecide }: Props) {
  const [answers, setAnswers] = useState<(string | undefined)[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;

  async function submit(work: () => Promise<void>) {
    setSending(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(errorMessage(e));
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
    <section className="questions" aria-label="Questions from Synthesis">
      <header>
        <span>{questions.length === 1 ? "Pick an answer, or type your own below" : `Answer ${questions.length} questions, or type your own below`}</span>
        <button type="button" className="icon-button" aria-label="Hide questions" title="Hide" onClick={() => setHidden(true)}><Icon name="close" /></button>
      </header>
      {questions.map((q, i) => (
        <fieldset key={i} disabled={locked}>
          <legend>{q.question}</legend>
          <div className="options">
            {q.options.map((option) => (
              <button type="button" key={option} className="option" aria-pressed={answers[i] === option} onClick={() => pick(i, option)}>
                {option}
              </button>
            ))}
          </div>
        </fieldset>
      ))}
      <footer>
        {sending ? <span className="muted"><span className="spinner" /> Sending</span> : <span className="muted">{answers.filter(Boolean).length} of {questions.length} answered</span>}
        <button type="button" className="text-button" disabled={locked} onClick={() => void submit(onDecide)}>Decide for me</button>
      </footer>
      {error && <p className="error-text" role="alert">{error}</p>}
    </section>
  );
}
