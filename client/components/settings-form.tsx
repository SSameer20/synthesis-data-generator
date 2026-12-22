"use client";

import { useEffect, useState } from "react";
import { errorMessage, getLocalModels, getSettings, saveSettings, type Provider, type Settings } from "@/lib/api";
import { useI18n } from "@/lib/i18n";

const NAMES: Record<Provider, string> = { openai: "OpenAI", gemini: "Gemini", local: "Local model" };

export function SettingsForm() {
  const { tr, msg, rich } = useI18n();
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
      return found.length ? tr(found.length === 1 ? "Connected. {n} model found." : "Connected. {n} models found.", { n: found.length }) : tr("Connected, but no model is installed there yet.");
    });

  const local = provider === "local";
  const current = settings?.providers[provider];
  const hasKey = !!(current?.savedKey || current?.hasServerKey);
  const isActive = settings?.provider === provider;
  const localChanged = !isActive || baseUrl.trim() !== settings?.providers.local.baseUrl || model.trim() !== settings?.providers.local.model;
  const canSave = local ? !!baseUrl.trim() && !!model.trim() && (localChanged || !!apiKey.trim()) : !!apiKey.trim() || (hasKey && !isActive);

  return (
    <section className="settings-section">
      <p className="muted section-intro">{tr("Choose the AI model that understands requests, designs your data and picks tools.")}</p>
      {settings && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save(apiKey.trim() || undefined, tr("Saved. New requests use {model}.", { model: local ? model.trim() : NAMES[provider] }));
          }}
        >
          <div className="setting-row">
            <span className="setting-label" id="provider-label">{tr("Provider")}</span>
            <div className="setting-control" role="radiogroup" aria-labelledby="provider-label">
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
                <span><strong>{msg(NAMES[p])}</strong><span className="muted">{settings.providers[p].model || tr("Ollama, LM Studio, llama.cpp or vLLM on your own machine")}</span></span>
                {settings.provider === p && <span className="badge green">{tr("In use")}</span>}
              </label>
            ))}
            </div>
          </div>
          {local && (
            <>
              <div className="setting-row">
              <label className="setting-label" htmlFor="local-url">{tr("Server address")}</label>
              <div className="setting-control inline-field">
                <input
                  id="local-url" type="url" required autoComplete="off" spellCheck={false} value={baseUrl} placeholder="http://localhost:11434"
                  onChange={(e) => {
                    setBaseUrl(e.target.value);
                    setModels(null);
                  }}
                />
                <button type="button" className="button" disabled={!!busy || !baseUrl.trim()} onClick={findModels}>{tr(busy === "finding" ? "Connecting" : "Find models")}</button>
              </div>
              </div>
              <div className="setting-row">
              <label className="setting-label" htmlFor="local-model">{tr("Model")}</label>
              <div className="setting-control">
              {models?.length ? (
                <select id="local-model" className="full" value={model} onChange={(e) => setModel(e.target.value)}>
                  {models.map((m) => <option key={m}>{m}</option>)}
                </select>
              ) : (
                <input id="local-model" className="full" autoComplete="off" spellCheck={false} value={model} placeholder={tr("Find models, or type a name such as qwen3:8b")} onChange={(e) => setModel(e.target.value)} />
              )}
              <p className="muted field-hint">
                {rich("Messages then go only to this server. Requests are long: give the model a context of at least 16,000 tokens (for Ollama, start it with {code}).", { code: <code>OLLAMA_CONTEXT_LENGTH=16384</code> })}
              </p>
              </div>
              </div>
            </>
          )}
          <div className="setting-row">
          <label className="setting-label" htmlFor="api-key">{local ? tr("API key (optional)") : tr("{provider} API key", { provider: NAMES[provider] })}</label>
          <div className="setting-control">
          <input
            id="api-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={apiKey}
            placeholder={current?.savedKey ?? tr(local ? "Only if your server asks for one" : "Paste your key")}
            onChange={(e) => setApiKey(e.target.value)}
          />
          <p className="muted">
            {current?.savedKey ? (local ? tr("A key is saved.") : tr("Using your saved key {key}.", { key: current.savedKey })) : current?.hasServerKey ? tr("Using the key from the server's .env file.") : local ? "" : tr("No key yet.")}{" "}
            {tr("Saved keys are stored on the server in api.config.json.")}
          </p>
          </div>
          </div>
          <div className="settings-actions setting-offset">
            <button className="button primary" disabled={!!busy || !canSave}>{tr(busy === "saving" ? "Checking" : "Save")}</button>
            {current?.savedKey && (!local || isActive) && <button type="button" className="button" disabled={!!busy} onClick={() => save(null, tr("Saved key removed."))}>{tr("Remove saved key")}</button>}
          </div>
        </form>
      )}
      <p role="status" className={notice.error ? "error-text" : ""}>{msg(notice.text)}</p>
    </section>
  );
}
