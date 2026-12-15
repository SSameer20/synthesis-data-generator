"use client";

import { useRouter } from "next/navigation";
import { createContext, Fragment, useContext, useMemo, useState, type ReactNode } from "react";
import type { Language } from "./api";
import { ARABIC } from "./arabic";
import { formatTime } from "./format";
import { LANGUAGE_COOKIE, translate, translateMessage, type Text } from "./translate";

const LanguageContext = createContext<{ language: Language; setLanguage: (language: Language) => void }>({ language: "en", setLanguage: () => {} });

/** Holds the dashboard language. `initial` is the saved one, which the layout reads from the cookie. */
export function LanguageProvider({ initial, children }: { initial: Language; children: ReactNode }) {
  const [language, setState] = useState(initial);
  const router = useRouter();
  const value = useMemo(
    () => ({
      language,
      setLanguage: (next: Language) => {
        document.cookie = `${LANGUAGE_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
        setState(next);
        router.refresh(); // the page title and <html lang dir> come from the server
      },
    }),
    [language, router],
  );
  return <LanguageContext value={value}>{children}</LanguageContext>;
}

export const useSetLanguage = () => useContext(LanguageContext).setLanguage;

export function useI18n() {
  const { language } = useContext(LanguageContext);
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
