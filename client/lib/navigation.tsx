"use client";

import NextLink from "next/link";
import { usePathname, useRouter as useNextRouter } from "next/navigation";
import { useMemo, type ComponentProps } from "react";
import type { Language } from "./api";
import { useI18n } from "./i18n";
import { inLanguage, withoutLanguage } from "./translate";

// Pages are written without their language ("/jobs"); these add it ("/ar/jobs"). Use them instead of next/link and next/navigation.

export function Link({ href, ...props }: Omit<ComponentProps<typeof NextLink>, "href"> & { href: string }) {
  const { language } = useI18n();
  return <NextLink href={inLanguage(language, href)} {...props} />;
}

/** The path of the open page, without its language. */
export const usePath = () => withoutLanguage(usePathname());

export function useRouter() {
  const { language } = useI18n();
  const router = useNextRouter();
  return useMemo(
    () => ({
      push: (path: string) => router.push(inLanguage(language, path)),
      replace: (path: string) => router.replace(inLanguage(language, path)),
    }),
    [router, language],
  );
}

/** Opens the same page in the other language. */
export function useSetLanguage() {
  const router = useNextRouter();
  const path = usePath();
  return (language: Language) => router.replace(inLanguage(language, path), { scroll: false });
}
