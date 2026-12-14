"use client";

import { useEffect, useState } from "react";
import { errorMessage, getLocalModels, getSettings, saveSettings, type Provider, type Settings } from "@/lib/api";

const NAMES: Record<Provider, string> = { openai: "OpenAI", gemini: "Gemini", local: "Local model" };

export function SettingsForm() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [provider, setProvider] = useState<Provider>("openai");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [models, setModels] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<"saving" | "finding" | null>(null);
  const [notice, setNotice] = useState({ text: "", error: false });

  function show(loaded: Settings) {
    setSettings(loaded);
    setBaseUrl(loaded.providers.local.baseUrl);
    setModel(loaded.providers.local.model);
  }

  useEffect(() => {
    getSettings().then(
      (loaded) => {
        show(loaded);
        setProvider(loaded.provider);
      },
      (e) => setNotice({ text: errorMessage(e), error: true }),
    );
  }, []);

  async function run(kind: "saving" | "finding", action: () => Promise<string>) {
    setBusy(kind);
    setNotice({ text: "", error: false });
    try {
      setNotice({ text: await action(), error: false });
    } catch (e) {
      setNotice({ text: errorMessage(e), error: true });
    } finally {
      setBusy(null);
    }
  }

  const save = (key: string | null | undefined, done: string) =>
    run("saving", async () => {
      show(await saveSettings(provider === "local" ? { provider, apiKey: key, baseUrl: baseUrl.trim(), model: model.trim() } : { provider, apiKey: key }));
      setApiKey("");
      return done;
    });

  const findModels = () =>
    run("finding", async () => {
      setModels(null);
      const found = await getLocalModels(baseUrl.trim(), apiKey.trim() || undefined);
      setModels(found);
      if (found.length && !found.includes(model)) setModel(found[0]);
      return found.length ? `Connected. ${found.length} ${found.length === 1 ? "model" : "models"} found.` : "Connected, but no model is installed there yet.";
    });

  const local = provider === "local";
  const current = settings?.providers[provider];
  const hasKey = !!(current?.savedKey || current?.hasServerKey);
  const isActive = settings?.provider === provider;
  const localChanged = !isActive || baseUrl.trim() !== settings?.providers.local.baseUrl || model.trim() !== settings?.providers.local.model;
  const canSave = local ? !!baseUrl.trim() && !!model.trim() && (localChanged || !!apiKey.trim()) : !!apiKey.trim() || (hasKey && !isActive);

  return (
    <section className="page settings">
      <h1>Settings</h1>
      <p className="muted">Choose the AI model that understands requests, designs your data and picks tools.</p>
      {settings && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save(apiKey.trim() || undefined, `Saved. New requests use ${local ? model.trim() : NAMES[provider]}.`);
          }}
        >
          <fieldset>
            <legend>Provider</legend>
            {(Object.keys(NAMES) as Provider[]).map((p) => (
              <label key={p} className="provider">
                <input
                  type="radio"
                  name="provider"
                  checked={provider === p}
                  onChange={() => {
                    setProvider(p);
                    setApiKey("");
                    setNotice({ text: "", error: false });
                  }}
                />
                <span><strong>{NAMES[p]}</strong><span className="muted">{settings.providers[p].model || "Ollama, LM Studio, llama.cpp or vLLM on your own machine"}</span></span>
                {settings.provider === p && <span className="badge green">In use</span>}
              </label>
            ))}
          </fieldset>
          {local && (
            <>
              <label htmlFor="local-url">Server address</label>
              <div className="inline-field">
                <input
                  id="local-url" type="url" required autoComplete="off" spellCheck={false} value={baseUrl} placeholder="http://localhost:11434"
                  onChange={(e) => {
                    setBaseUrl(e.target.value);
                    setModels(null);
                  }}
                />
                <button type="button" className="button" disabled={!!busy || !baseUrl.trim()} onClick={findModels}>{busy === "finding" ? "Connecting" : "Find models"}</button>
              </div>
              <label htmlFor="local-model">Model</label>
              {models?.length ? (
                <select id="local-model" className="full" value={model} onChange={(e) => setModel(e.target.value)}>
                  {models.map((m) => <option key={m}>{m}</option>)}
                </select>
              ) : (
                <input id="local-model" className="full" autoComplete="off" spellCheck={false} value={model} placeholder="Find models, or type a name such as qwen3:8b" onChange={(e) => setModel(e.target.value)} />
              )}
              <p className="muted field-hint">
                Messages then go only to this server. Requests are long: give the model a context of at least 16,000 tokens (for Ollama, start it with <code>OLLAMA_CONTEXT_LENGTH=16384</code>).
              </p>
            </>
          )}
          <label htmlFor="api-key">{local ? "API key (optional)" : `${NAMES[provider]} API key`}</label>
          <input
            id="api-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={apiKey}
            placeholder={current?.savedKey ?? (local ? "Only if your server asks for one" : "Paste your key")}
            onChange={(e) => setApiKey(e.target.value)}
          />
          <p className="muted">
            {current?.savedKey ? (local ? "A key is saved. " : `Using your saved key ${current.savedKey}. `) : current?.hasServerKey ? "Using the key from the server's .env file. " : local ? "" : "No key yet. "}
            Saved keys are stored on the server in api.config.json.
          </p>
          <div className="settings-actions">
            <button className="button primary" disabled={!!busy || !canSave}>{busy === "saving" ? "Checking" : "Save"}</button>
            {current?.savedKey && (!local || isActive) && <button type="button" className="button" disabled={!!busy} onClick={() => save(null, "Saved key removed.")}>Remove saved key</button>}
          </div>
        </form>
      )}
      <p role="status" className={notice.error ? "error-text" : ""}>{notice.text}</p>
    </section>
  );
}
