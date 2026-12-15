import type { Metadata } from "next";
import { cookies } from "next/headers";
import type { Language } from "./api";
import { LANGUAGE_COOKIE, translate, type Text } from "./translate";

/** The dashboard language of this request. */
export const getLanguage = async (): Promise<Language> => ((await cookies()).get(LANGUAGE_COOKIE)?.value === "ar" ? "ar" : "en");

/** Page metadata with a translated title. */
export const titled = async (title: Text): Promise<Metadata> => ({ title: translate(await getLanguage(), title) });
