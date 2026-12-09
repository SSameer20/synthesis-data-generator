"use client";

import { useRouter } from "next/navigation";
import { useRef } from "react";
import { sendMessage } from "@/lib/api";
import { useShell } from "./app-shell";
import { Composer, type ComposerHandle } from "./composer";
import { Icon, Logo } from "./icons";

const EXAMPLES = [
  { title: "Online shop", text: "Customers, products, orders and reviews.", prompt: "Online shop with 1000 customers, 100 products, orders, order items and product reviews" },
  { title: "SaaS billing", text: "Users, plans, subscriptions and payments.", prompt: "SaaS app with 500 users, 4 plans, their subscriptions and payments" },
  { title: "Clinic visits", text: "Patients, doctors and their appointments.", prompt: "Clinic with 300 patients, 20 doctors and their appointments" },
  { title: "Your own schema", text: "Add a sql, json, csv, xlsx, txt or pdf file." },
];

export function NewChat() {
  const router = useRouter();
  const { refresh } = useShell();
  const composer = useRef<ComposerHandle>(null);

  return (
    <section className="chat new">
      <div className="chat-scroll">
        <div className="hero">
          <Logo />
          <h1>What <em>data</em> do you need today?</h1>
          <p>Describe the tables and roughly how many rows. Type @ to work on a project or ask about an export job.</p>
          <div className="cards">
            {EXAMPLES.map(({ title, text, prompt }) => (
              <button key={title} onClick={() => (prompt ? composer.current?.setText(prompt) : composer.current?.pickFiles())}>
                <strong>{title}</strong>
                <span className="card-arrow"><Icon name={prompt ? "arrow" : "plus"} /></span>
                <span className="card-text">{text}</span>
              </button>
            ))}
          </div>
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
