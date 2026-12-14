"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { getSettings, sendMessage } from "@/lib/api";
import { DOMAINS } from "@/lib/domains";
import { useShell } from "./app-shell";
import { Composer, type ComposerHandle } from "./composer";
import { Icon, Logo } from "./icons";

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
          <Logo />
          <h1>What <em>data</em> do you need today?</h1>
          <p>Pick a starting point or describe the tables and roughly how many rows. Type @ to work on a project or ask about an export job.</p>
          {!ready && (
            <p className="setup-notice" role="status">
              No AI model is set up yet. <Link href="/settings">Add a key or a local model</Link> to start.
            </p>
          )}
          <div className="domain-cards">
            {Object.entries(DOMAINS).map(([id, { name, icon, description, starters }]) => (
              <section key={id} className={`domain-card domain-${id}`} aria-labelledby={`domain-${id}`}>
                <span className="domain-icon"><Icon name={icon} /></span>
                <h2 id={`domain-${id}`}>{name}</h2>
                <p>{description}</p>
                <ul>
                  {starters.map((s) => (
                    <li key={s.label}>
                      <button title={s.prompt} onClick={() => composer.current?.setText(s.prompt)}><span>{s.label}</span><Icon name="arrow" /></button>
                    </li>
                  ))}
                </ul>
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
