"use client";

import { useState, type ReactNode } from "react";
import { useI18n } from "@/lib/i18n";
import type { Text } from "@/lib/translate";
import { DatabaseSettings } from "./database-settings";
import { IntegrationSettings } from "./integration-settings";
import { LanguageSetting } from "./language-setting";
import { SettingsForm } from "./settings-form";

/** One entry per group of settings. Add a tab here for a new group (profile, integrations, ...). */
const TABS: { id: string; label: Text; panel: () => ReactNode }[] = [
  { id: "model", label: "AI model", panel: () => <SettingsForm /> },
  { id: "databases", label: "Databases", panel: () => <DatabaseSettings /> },
  { id: "integrations", label: "Integrations", panel: () => <IntegrationSettings /> },
  { id: "general", label: "General", panel: () => <LanguageSetting /> },
];

export function SettingsTabs() {
  const { tr } = useI18n();
  const [tab, setTab] = useState(TABS[0].id);
  const current = TABS.find((t) => t.id === tab) ?? TABS[0];

  // Arrow keys move between tabs, as in any tab list.
  function onKey(e: React.KeyboardEvent, index: number) {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const rtl = document.dir === "rtl" ? -1 : 1;
    const next = TABS[(index + step * rtl + TABS.length) % TABS.length];
    setTab(next.id);
    document.getElementById(`tab-${next.id}`)?.focus();
  }

  return (
    <div className="page settings">
      <header className="settings-head">
        <h1>{tr("Settings")}</h1>
        <p className="muted">{tr("Manage the AI model, database servers, integrations and how the dashboard looks.")}</p>
      </header>
      <div className="settings-tabs" role="tablist" aria-label={tr("Settings")}>
        {TABS.map((t, i) => (
          <button
            key={t.id}
            id={`tab-${t.id}`}
            role="tab"
            aria-selected={t.id === current.id}
            aria-controls="settings-panel"
            tabIndex={t.id === current.id ? 0 : -1}
            onClick={() => setTab(t.id)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {tr(t.label)}
          </button>
        ))}
      </div>
      <div id="settings-panel" role="tabpanel" aria-labelledby={`tab-${current.id}`} className="settings-panel">
        <h2>{tr(current.label)}</h2>
        {current.panel()}
      </div>
    </div>
  );
}
