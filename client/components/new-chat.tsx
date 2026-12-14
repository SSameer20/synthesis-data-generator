"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { getSettings, sendMessage } from "@/lib/api";
import { DOMAINS } from "@/lib/domains";
import { useShell } from "./app-shell";
import { Composer, type ComposerHandle } from "./composer";
import { Icon } from "./icons";

export function NewChat() {
  const router = useRouter();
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
          <h1>Generate realistic test data</h1>
          <p>Describe your tables and row counts, or start from a template. Type @ to reference a project or an export job.</p>
          {!ready && (
            <p className="setup-notice" role="status">
              No AI model is set up yet. <Link href="/settings">Add a key or a local model</Link> to start.
            </p>
          )}
          <div className="domain-cards">
            {Object.entries(DOMAINS).map(([id, { name, title, description, preview, starters: [first, ...others] }]) => (
              <section key={id} className={`domain-card domain-${id}`} aria-labelledby={`domain-${id}`}>
                <p className="domain-label">{name}</p>
                <h2 id={`domain-${id}`}>{title}</h2>
                <p>{description}</p>
                <div className="sheet" aria-hidden="true">
                  <span className="sheet-badge">{preview.badge}</span>
                  <span className="sheet-file"><Icon name="table" />{preview.file}</span>
                  {preview.rows.map((row) => (
                    <span key={row.value} className="sheet-row"><span>{row.value}</span><span className={row.tone}>{row.status}</span></span>
                  ))}
                </div>
                <button className="domain-start" title={first.prompt} onClick={() => composer.current?.setText(first.prompt)}>{first.label}<Icon name="send" /></button>
                <div className="domain-more">
                  {others.map((s) => (
                    <button key={s.label} title={s.prompt} onClick={() => composer.current?.setText(s.prompt)}>{s.label}</button>
                  ))}
                </div>
              </section>
            ))}
          </div>
          <button className="own-schema" onClick={() => composer.current?.pickFiles()}>
            <Icon name="file" /><span><strong>Use your own schema</strong> <span className="muted">sql, json, csv, xlsx, txt or pdf</span></span><Icon name="plus" />
          </button>
        </div>
      </div>
      <Composer
        draftKey="new"
        handle={composer}
        placeholder="Describe your dataset"
        onSend={async (message) => {
          const { id } = await sendMessage(message);
          void refresh();
          router.push(`/${id}`);
        }}
      />
    </section>
  );
}
