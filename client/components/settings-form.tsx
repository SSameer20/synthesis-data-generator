"use client";

import { useEffect, useState } from "react";
import { errorMessage, getSettings, saveSettings, type Provider, type Settings } from "@/lib/api";

const NAMES: Record<Provider, string> = { openai: "OpenAI", gemini: "Gemini" };

export function SettingsForm() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [provider, setProvider] = useState<Provider>("openai");
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState({ text: "", error: false });

  useEffect(() => {
    getSettings().then(
      (loaded) => {
        setSettings(loaded);
        setProvider(loaded.provider);
      },
      (e) => setNotice({ text: errorMessage(e), error: true }),
    );
  }, []);

  async function save(key: string | null | undefined, done: string) {
    setSaving(true);
    setNotice({ text: "", error: false });
    try {
      setSettings(await saveSettings(provider, key));
      setApiKey("");
      setNotice({ text: done, error: false });
    } catch (e) {
      setNotice({ text: errorMessage(e), error: true });
    } finally {
      setSaving(false);
    }
  }

  const current = settings?.providers[provider];
  const hasKey = !!(current?.savedKey || current?.hasServerKey);

  return (
    <section className="page settings">
      <h1>Settings</h1>
      <p className="muted">Choose which AI provider designs your data.</p>
      {settings && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save(apiKey.trim() || undefined, `Saved. New requests use ${NAMES[provider]}.`);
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
                <span><strong>{NAMES[p]}</strong><span className="muted">{settings.providers[p].model}</span></span>
                {settings.provider === p && <span className="badge green">In use</span>}
              </label>
            ))}
          </fieldset>
          <label htmlFor="api-key">{NAMES[provider]} API key</label>
          <input
            id="api-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={apiKey}
            placeholder={current?.savedKey ?? "Paste your key"}
            onChange={(e) => setApiKey(e.target.value)}
          />
          <p className="muted">
            {current?.savedKey ? `Using your saved key ${current.savedKey}. ` : current?.hasServerKey ? "Using the key from the server's .env file. " : "No key yet. "}
            Saved keys are stored on the server in api.config.json.
          </p>
          <div className="settings-actions">
            <button className="button primary" disabled={saving || (!apiKey.trim() && (!hasKey || settings.provider === provider))}>{saving ? "Checking" : "Save"}</button>
            {current?.savedKey && <button type="button" className="button" disabled={saving} onClick={() => save(null, "Saved key removed.")}>Remove saved key</button>}
          </div>
        </form>
      )}
      <p role="status" className={notice.error ? "error-text" : ""}>{notice.text}</p>
    </section>
  );
}
