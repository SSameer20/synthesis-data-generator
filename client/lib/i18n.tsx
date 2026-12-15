"use client";

import { useRouter } from "next/navigation";
import { createContext, Fragment, useContext, useMemo, type ReactNode } from "react";
import type { Language } from "./api";
import { ARABIC } from "./arabic";
import { formatTime } from "./format";
import { LANGUAGE_COOKIE, translate, translateMessage, type Text } from "./translate";

const LanguageContext = createContext<Language>("en");

/** The layout passes the language from the cookie, so it is the only source. */
export const LanguageProvider = ({ language, children }: { language: Language; children: ReactNode }) => <LanguageContext value={language}>{children}</LanguageContext>;

/** Saves the choice and renders the page again in that language. Open chats and typed text stay. */
export function useSetLanguage() {
  const router = useRouter();
  return (language: Language) => {
    document.cookie = `${LANGUAGE_COOKIE}=${language}; path=/; max-age=31536000; samesite=lax`;
    router.refresh();
  };
}

export function useI18n() {
  const language = useContext(LanguageContext);
  return useMemo(
    () => ({
      language,
      /** A fixed text, with {names} filled in. */
      tr: (text: Text, vars?: Record<string, string | number>) => translate(language, text, vars),
      /** A fixed text with elements in place of {names}. */
      rich: (text: Text, vars: Record<string, ReactNode>) =>
        (language === "ar" ? ARABIC[text] : text).split(/\{(\w+)\}/).map((part, i) => (i % 2 ? language === "ar" ? <bdi key={i}>{vars[part]}</bdi> : <Fragment key={i}>{vars[part]}</Fragment> : part)),
      /** A text from the server, such as an error. */
      msg: (message: string) => translateMessage(language, message),
      time: (time: string) => formatTime(time, language),
    }),
    [language],
  );
}
