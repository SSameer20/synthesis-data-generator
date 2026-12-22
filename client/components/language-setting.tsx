"use client";

import type { Language } from "@/lib/api";
import { useI18n, useSetLanguage } from "@/lib/i18n";

/** Each language in its own words, so it can be found from the other one. */
const LANGUAGES: Record<Language, string> = { en: "English", ar: "العربية" };

/** Switches the dashboard at once; there is nothing to save. */
export function LanguageSetting() {
  const { language, tr } = useI18n();
  const setLanguage = useSetLanguage();
  return (
    <div className="language-setting setting-row">
      <span className="setting-label" id="language-label">{tr("Language")}<span className="muted">{tr("Language of the dashboard. In chats, replies follow the language you write in.")}</span></span>
      <div className="setting-control segmented" role="radiogroup" aria-labelledby="language-label">
        {(Object.keys(LANGUAGES) as Language[]).map((l) => (
          <label key={l} lang={l}><input type="radio" name="language" checked={language === l} onChange={() => setLanguage(l)} />{LANGUAGES[l]}</label>
        ))}
      </div>
    </div>
  );
}
