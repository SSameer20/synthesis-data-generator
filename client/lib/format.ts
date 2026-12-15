import type { Language } from "./api";

/** Between invisible marks that keep "40 ms" in this order inside Arabic text. */
export const formatDuration = (ms: number) => `\u2066${ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`}\u2069`;

/** Arabic month names with the digits 0-9, as everywhere else. */
export const dateLocale = (language: Language) => (language === "ar" ? "ar-u-nu-latn" : "en");

export const formatTime = (time: string, language: Language) => new Date(time).toLocaleString(dateLocale(language), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
