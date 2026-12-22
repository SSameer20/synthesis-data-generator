import { SettingsTabs } from "@/components/settings-tabs";
import { titled } from "@/lib/server-language";

export const generateMetadata = () => titled("Settings");

export default function SettingsPage() {
  return (
    <div className="settings-page">
      <SettingsTabs />
    </div>
  );
}
