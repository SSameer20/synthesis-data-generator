import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { lang } from "next/root-params";
import type { Language } from "./api";
import { translate, type Text } from "./translate";

/** The dashboard language: the [lang] part of the URL. */
export async function getLanguage(): Promise<Language> {
  const language = await lang();
  return language === "en" || language === "ar" ? language : notFound();
}

/** Page metadata with a translated title. */
export const titled = async (title: Text): Promise<Metadata> => ({ title: translate(await getLanguage(), title) });
