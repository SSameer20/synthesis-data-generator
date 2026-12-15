import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { LanguageProvider } from "@/lib/i18n";
import { getLanguage } from "@/lib/server-language";
import "../globals.css";

export const metadata: Metadata = {
  title: { default: "Synthesis Data Generator", template: "%s · Synthesis" },
  description: "Generate realistic, related test data from a description.",
};

export const viewport: Viewport = { colorScheme: "light" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const language = await getLanguage();
  return (
    <html lang={language} dir={language === "ar" ? "rtl" : "ltr"}>
      <body><LanguageProvider language={language}><AppShell>{children}</AppShell></LanguageProvider></body>
    </html>
  );
}
