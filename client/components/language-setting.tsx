"use client";

import type { Language } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useSetLanguage } from "@/lib/navigation";

/** Each language in its own words, so it can be found from the other one. */
const LANGUAGES: Record<Language, string> = { en: "English", ar: "العربية" };

/** Switches the dashboard at once; there is nothing to save. */
export function LanguageSetting() {
  const { language, tr } = useI18n();
  const setLanguage = useSetLanguage();
  return (
    <fieldset className="language-setting">
      <legend>{tr("Language")}</legend>
      <div className="segmented">
        {(Object.keys(LANGUAGES) as Language[]).map((l) => (
          <label key={l} lang={l}><input type="radio" name="language" checked={language === l} onChange={() => setLanguage(l)} />{LANGUAGES[l]}</label>
        ))}
      </div>
      <p className="muted">{tr("Language of the dashboard. In chats, replies follow the language you write in.")}</p>
    </fieldset>
  );
}
