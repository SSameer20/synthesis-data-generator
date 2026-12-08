"use client";

import { useState } from "react";
import type { Run } from "@/lib/api";

const EXAMPLES = [
  { label: "Online shop", prompt: "Online shop with 1000 customers, 100 products, orders, order items and product reviews" },
  { label: "SaaS billing", prompt: "SaaS app with 500 users, 4 plans, their subscriptions and payments" },
  { label: "Clinic", prompt: "Clinic with 300 patients, 20 doctors and their appointments" },
];

const STEPS = [
  { id: "guardrail", label: "Check request" },
  { id: "research", label: "Design schema" },
  { id: "generate", label: "Generate data" },
] as const;

interface Props {
  run: Run | null;
  projects: string[];
  onGenerate: (prompt: string, project?: string) => void;
  onOpen: (path: string) => void;
}

export function GeneratePanel({ run, projects, onGenerate, onOpen }: Props) {
  const [prompt, setPrompt] = useState("");
  const [project, setProject] = useState("");
  const running = run?.status === "running";

  return (
    <section className="generate">
      <h1>Generate a dataset</h1>
      <p className="muted">Describe the tables you need and roughly how many rows.</p>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          onGenerate(prompt, project || undefined);
        }}
      >
        <textarea
          aria-label="Dataset description"
          rows={5}
          maxLength={10_000}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={project ? "What should change in the new version?" : "Online shop with 1000 customers, orders and reviews"}
        />
        {!project && (
          <div className="examples">
            <span className="muted">Try</span>
            {EXAMPLES.map((e) => (
              <button type="button" className="text-button" key={e.label} onClick={() => setPrompt(e.prompt)}>{e.label}</button>
            ))}
          </div>
        )}
        <div className="form-actions">
          <label>
            <span className="muted">Save to</span>
            <select value={project} onChange={(e) => setProject(e.target.value)}>
              <option value="">New project</option>
              {projects.map((p) => <option key={p} value={p}>New version of {p}</option>)}
            </select>
          </label>
          <button className="button primary" disabled={running || !prompt.trim()}>{running ? "Generating" : "Generate"}</button>
        </div>
      </form>

      <div aria-live="polite">{run && <RunStatus run={run} onOpen={onOpen} />}</div>
    </section>
  );
}

function RunStatus({ run, onOpen }: { run: Run; onOpen: Props["onOpen"] }) {
  if (run.status === "running") {
    const current = STEPS.findIndex((s) => s.id === run.step);
    return (
      <ol className="steps">
        {STEPS.map((step, i) => (
          <li key={step.id} className={i < current ? "complete" : i === current ? "current" : ""}>
            <span className="marker">{i < current ? "✓" : i === current ? <span className="spinner" /> : ""}</span>
            {step.label}
          </li>
        ))}
      </ol>
    );
  }
  if ("error" in run) return <p className="notice error">{run.error}</p>;

  const { project, version, tables, errors } = run.result;
  return (
    <div className="result">
      <h2>{project} <span className="muted">{version}</span></h2>
      {errors.length > 0 && <p className="notice error">Some rows could not be generated. {errors[0]}</p>}
      <ul>
        {tables.map((t) => (
          <li key={t.name}>
            <button disabled={t.writtenRows === 0} onClick={() => onOpen(`${project}/${version}/${t.name}.csv`)}>
              <span>{t.name}</span>
              <span className="muted">{t.writtenRows.toLocaleString("en")} rows</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
