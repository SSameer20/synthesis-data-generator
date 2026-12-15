import type { Language } from "./api";
import { ARABIC } from "./arabic";

/** Cookie with the language used last, for links without one. The URL decides what is shown. */
export const LANGUAGE_COOKIE = "language";

/** "/ar/jobs" is Arabic; null when the path has no language. */
export const pathLanguage = (path: string) => (/^\/(en|ar)(?=\/|$)/.exec(path)?.[1] ?? null) as Language | null;
export const withoutLanguage = (path: string) => path.replace(/^\/(en|ar)(?=\/|$)/, "") || "/";
/** "/jobs" in Arabic is "/ar/jobs". */
export const inLanguage = (language: Language, path: string) => `/${language}${path === "/" ? "" : path}`;

/** An English text of the dashboard that has an Arabic version. */
export type Text = keyof typeof ARABIC;

type Vars = Record<string, string | number>;

/** Invisible marks: a value keeps its own direction inside Arabic, so "1–50" is not shown as "50–1". */
const isolate = (value: string | number) => `${/\p{Script=Arabic}/u.test(String(value)) ? "\u2068" : "\u2066"}${value}\u2069`;

/** A dashboard text in the given language, with {names} filled in. */
export function translate(language: Language, text: Text, vars: Vars = {}): string {
  const arabic = language === "ar";
  return (arabic ? ARABIC[text] : text).replace(/\{(\w+)\}/g, (_, name: string) => (arabic ? isolate(vars[name]) : String(vars[name])));
}

/** For texts written by the server: translated when known, otherwise as they are. */
export const translateMessage = (language: Language, message: string) => (Object.hasOwn(ARABIC, message) ? translate(language, message as Text) : message);
