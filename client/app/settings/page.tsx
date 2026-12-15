import { DatabaseSettings } from "@/components/database-settings";
import { SettingsForm } from "@/components/settings-form";
import { titled } from "@/lib/server-language";

export const generateMetadata = () => titled("Settings");

export default function SettingsPage() {
  return (
    <div className="settings-page">
      <SettingsForm />
      <DatabaseSettings />
    </div>
  );
}
