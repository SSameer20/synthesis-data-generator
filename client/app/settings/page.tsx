import type { Metadata } from "next";
import { DatabaseSettings } from "@/components/database-settings";
import { SettingsForm } from "@/components/settings-form";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <div className="settings-page">
      <SettingsForm />
      <DatabaseSettings />
    </div>
  );
}
