"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { getSettings, sendMessage } from "@/lib/api";
import { DOMAINS } from "@/lib/domains";
import { useI18n } from "@/lib/i18n";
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
          <h1>{tr("Generate realistic test data")}</h1>
          <p>{tr("Describe your tables and row counts, or start from a template. Type @ to reference a project or an export job.")}</p>
          {!ready && (
            <p className="setup-notice" role="status">
              {rich("No AI model is set up yet. {link} to start.", { link: <Link href="/settings">{tr("Add a key or a local model")}</Link> })}
            </p>
          )}
          <div className="domain-cards">
            {Object.entries(DOMAINS).map(([id, { name, title, preview, starters }]) => (
              <section key={id} className={`domain-card domain-${id}`} aria-labelledby={`domain-${id}`}>
                <p className="domain-label">{tr(name)}</p>
                {/* The button covers the whole card; the templates below lie above it. */}
                <h2 id={`domain-${id}`}><button title={tr(starters[0].prompt)} onClick={() => composer.current?.setText(tr(starters[0].prompt))}>{tr(title)}</button></h2>
                <div className="sheet" dir="ltr" aria-hidden="true">
                  <span className="sheet-badge" dir="auto">{tr(preview.badge)}</span>
                  <span className="sheet-file"><Icon name="table" />{preview.file}</span>
                  {preview.rows.map((row) => (
                    <span key={row.value} className="sheet-row"><span>{row.value}</span><span className={row.tone}>{row.status}</span></span>
                  ))}
                </div>
                <div className="domain-more">
                  {starters.map((s) => (
                    <button key={s.label} title={tr(s.prompt)} onClick={() => composer.current?.setText(tr(s.prompt))}>{tr(s.label)}</button>
                  ))}
                </div>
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
