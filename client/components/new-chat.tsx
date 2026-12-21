"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { getSettings, sendMessage, type MessageInput } from "@/lib/api";
import { DOMAINS } from "@/lib/domains";
import { useI18n } from "@/lib/i18n";
import { useShell } from "./app-shell";
import { Composer, type ComposerHandle } from "./composer";
import { Icon } from "./icons";
import { QuestionPicker } from "./question-picker";

type DomainId = keyof typeof DOMAINS;
/** What a picked domain asks: own schema? then attach it, or create one? "describe" waits for the user's own words. */
interface Setup {
  domain: DomainId;
  step: "own" | "attach" | "create" | "describe";
}

export function NewChat() {
  const router = useRouter();
  const { language, tr, rich } = useI18n();
  const { refresh } = useShell();
  const composer = useRef<ComposerHandle>(null);
  const [ready, setReady] = useState(true);
  const [setup, setSetup] = useState<Setup | null>(null);

  useEffect(() => {
    getSettings().then((s) => setReady(s.ready), () => {}); // the sidebar already says when the server is down
  }, []);

  /** With a picked domain the chat is guided: schema, sample rows and row count are confirmed one by one. */
  async function start(message: MessageInput) {
    const { id } = await sendMessage({ ...message, guided: setup !== null });
    void refresh();
    router.push(`/${id}`);
  }

  const asked = setup && setup.step !== "describe" ? askSetup(setup) : null;

  /** The question of a step, with what each answer does. */
  function askSetup({ domain, step }: Setup): { question: string; answers: [string, () => void | Promise<void>][] } {
    const go = (next: Setup["step"]) => () => setSetup({ domain, step: next });
    const { name, prompt } = DOMAINS[domain];
    if (step === "own") return { question: tr("Do you have your own {domain} schema?", { domain: tr(name) }), answers: [[tr("Yes"), go("attach")], [tr("No"), go("create")]] };
    if (step === "attach") {
      return {
        question: tr("Attach your schema file, or paste the schema in the message box, then send it."),
        answers: [[tr("Attach a file"), () => composer.current?.pickFiles()], [tr("I have no schema"), go("create")]],
      };
    }
    return {
      question: tr("Should I create a {domain} schema for you?", { domain: tr(name) }),
      answers: [
        [tr("Yes, create it"), () => start({ text: `${tr("Design a schema for this:")} ${tr(prompt)}`, attachments: [] })],
        [tr("I will describe it first"), () => {
          composer.current?.setText(tr(prompt));
          go("describe")();
        }],
      ],
    };
  }

  return (
    <section className="chat new">
      <div className="chat-scroll">
        <div className="hero">
          <h1>{tr("Generate domain specific data")}</h1>
          <p>{tr("Pick a domain to start, or describe your own dataset.")}</p>
          {!ready && (
            <p className="setup-notice" role="status">
              {rich("No AI model is set up yet. {link} to start.", { link: <Link href="/settings">{tr("Add a key or a local model")}</Link> })}
            </p>
          )}
          <div className="domain-cards">
            {(Object.keys(DOMAINS) as DomainId[]).map((id) => {
              const { name, title, image } = DOMAINS[id];
              return (
              <section key={id} className={`domain-card ${setup?.domain === id ? "picked" : ""}`} aria-labelledby={`domain-${id}`}>
                <Image src={image} alt="" sizes="300px" loading="eager" />
                {/* The button covers the whole card. */}
                <h2 id={`domain-${id}`}><button aria-pressed={setup?.domain === id} onClick={() => setSetup({ domain: id, step: "own" })}>{tr(name)}</button></h2>
                <p>{tr(title)}</p>
              </section>
              );
            })}
          </div>
          <button className="own-schema" onClick={() => composer.current?.pickFiles()}>
            <Icon name="file" /><span><strong>{tr("Use your own schema")}</strong> <span className="muted">{tr("sql, json, csv, xlsx, txt or pdf")}</span></span><Icon name="plus" />
          </button>
        </div>
      </div>
      <div className="chat-bottom">
      {asked && (
        <QuestionPicker
          key={`${setup!.domain}/${setup!.step}`}
          language={language}
          questions={[{ question: asked.question, options: asked.answers.map(([answer]) => answer) }]}
          // An answer of the user's own describes what they want, for the picked domain.
          onAnswer={async (answer) => {
            const picked = asked.answers.find(([a]) => a === answer);
            if (picked) return picked[1]();
            await start({ text: `${tr(DOMAINS[setup!.domain].name)}: ${answer}`, attachments: [] });
          }}
          onHide={() => setSetup(null)}
        />
      )}
      <Composer
        draftKey="new"
        handle={composer}
        dir={language === "ar" ? "rtl" : "ltr"}
        placeholder={tr(setup?.step === "attach" ? "Paste your schema, or attach a file" : "Describe your dataset")}
        onSend={start}
      />
      </div>
    </section>
  );
}
