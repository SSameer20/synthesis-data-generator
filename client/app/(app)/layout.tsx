import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";

/** Every page except the landing page has the sidebar. */
export default function AppLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
