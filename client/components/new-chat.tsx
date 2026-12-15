"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { getSettings, sendMessage } from "@/lib/api";
import { DOMAINS } from "@/lib/domains";
import { useI18n } from "@/lib/i18n";
import { Link, useRouter } from "@/lib/navigation";
import { useShell } from "./app-shell";
import { Composer, type ComposerHandle } from "./composer";
import { Icon } from "./icons";

export function NewChat() {
  const router = useRouter();
  const { language, tr, rich } = useI18n();
  const { refresh } = useShell();
  const composer = useRef<ComposerHandle>(null);
  const [ready, setReady] = useState(true);

  useEffect(() => {
    getSettings().then((s) => setReady(s.ready), () => {}); // the sidebar already says when the server is down
  }, []);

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
            {Object.entries(DOMAINS).map(([id, { name, title, image, prompt }]) => (
              <section key={id} className={`domain-card domain-${id}`} aria-labelledby={`domain-${id}`}>
                <Image src={image} alt="" sizes="300px" loading="eager" />
                {/* The button covers the whole card. */}
                <h2 id={`domain-${id}`}><button title={tr(prompt)} onClick={() => composer.current?.setText(tr(prompt))}>{tr(name)}</button></h2>
                <p>{tr(title)}</p>
              </section>
            ))}
          </div>
          <button className="own-schema" onClick={() => composer.current?.pickFiles()}>
            <Icon name="file" /><span><strong>{tr("Use your own schema")}</strong> <span className="muted">{tr("sql, json, csv, xlsx, txt or pdf")}</span></span><Icon name="plus" />
          </button>
        </div>
      </div>
      <Composer
        draftKey="new"
        handle={composer}
        dir={language === "ar" ? "rtl" : "ltr"}
        placeholder={tr("Describe your dataset")}
        onSend={async (message) => {
          const { id } = await sendMessage(message);
          void refresh();
          router.push(`/${id}`);
        }}
      />
    </section>
  );
}
