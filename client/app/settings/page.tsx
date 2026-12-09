import { DatabaseSettings } from "@/components/database-settings";
import { SettingsForm } from "@/components/settings-form";

export default function SettingsPage() {
  return (
    <div className="settings-page">
      <SettingsForm />
      <DatabaseSettings />
    </div>
  );
}
