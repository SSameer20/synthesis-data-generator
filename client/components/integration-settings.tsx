"use client";

import { useEffect, useState } from "react";
import { disconnectIntegration, errorMessage, getIntegrations, integrationAuthUrl, setIntegrationEnabled, type Integration, type IntegrationId } from "@/lib/api";
import { useI18n } from "@/lib/i18n";

/** Tools the assistant can use through their MCP servers. Sign-ins are stored on the server in user.json. */
export function IntegrationSettings() {
  const { tr, msg, rich } = useI18n();
  const [list, setList] = useState<Integration[] | null>(null);
  const [asking, setAsking] = useState<IntegrationId | null>(null);
  const [busy, setBusy] = useState<IntegrationId | null>(null);
  const [notice, setNotice] = useState({ text: "", error: false });

  const load = () => getIntegrations().then(setList, (e) => setNotice({ text: errorMessage(e), error: true }));
  useEffect(() => {
    void load();
    // The sign-in popup reports back when it is done.
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== location.origin || typeof e.data?.integration !== "boolean") return;
      setAsking(null);
      setNotice(e.data.integration ? { text: tr("Connected."), error: false } : { text: tr("Sign-in failed."), error: true });
      void load();
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function run(id: IntegrationId, action: () => Promise<Integration[]>, done = "") {
    setBusy(id);
    setNotice({ text: "", error: false });
    try {
      setList(await action());
      setNotice({ text: done, error: false });
      return true;
    } catch (e) {
      setNotice({ text: errorMessage(e), error: true });
      return false;
    } finally {
      setBusy(null);
    }
  }

  function toggle(item: Integration, on: boolean) {
    // Turning on without a sign-in asks to authenticate first.
    if (on && !item.connected) {
      setAsking(item.id);
      return;
    }
    if (!on && asking === item.id) setAsking(null);
    void run(item.id, () => setIntegrationEnabled(item.id, on));
  }

  function authenticate(item: Integration) {
    const popup = window.open(integrationAuthUrl(item.id), `auth-${item.id}`, "width=520,height=680");
    if (!popup) setNotice({ text: tr("Allow popups for this page to sign in."), error: true });
    else setNotice({ text: tr("Waiting for the sign-in in the other window…"), error: false });
  }

  return (
    <section className="settings-section integrations">
      <p className="muted section-intro">{tr("Connect tools the assistant can use in chats. Sign-ins are stored on the server in user.json.")}</p>
      {list?.map((item) => (
        <div key={item.id} className="setting-row integration">
          <span className="setting-label" id={`integration-${item.id}`}>
            {item.name}
            <span className="muted">{msg(item.description)}</span>
          </span>
          <div className="setting-control">
            <div className="integration-status">
              <label className="switch">
                <input type="checkbox" role="switch" aria-labelledby={`integration-${item.id}`} checked={item.enabled || asking === item.id} disabled={busy === item.id} onChange={(e) => toggle(item, e.target.checked)} />
                <span aria-hidden="true" />
              </label>
              {item.connected ? (
                <span className="muted">{item.account ? tr("Signed in as {account}", { account: item.account }) : tr("Signed in")}{!item.enabled && ` · ${tr("Off")}`}</span>
              ) : (
                <span className="muted">{tr("Not connected")}</span>
              )}
              {item.connected && (
                <button type="button" className="link-button" disabled={busy === item.id} onClick={() => run(item.id, () => disconnectIntegration(item.id), tr("Disconnected."))}>{tr("Disconnect")}</button>
              )}
            </div>
            {asking === item.id && (
              <div className="integration-auth">
                {item.oauth ? (
                  <>
                    <p className="muted">{tr("Sign in to {name} to turn it on. A new window opens for the sign-in.", { name: item.name })}</p>
                    <div><button type="button" className="button primary" onClick={() => authenticate(item)}>{tr("Authenticate")}</button></div>
                  </>
                ) : (
                  <p className="muted">{rich("Sign-in for {name} is not set up yet. Add {env} to server/.env and restart the server.", { name: item.name, env: <code>{item.envNames}</code> })}</p>
                )}
              </div>
            )}
          </div>
        </div>
      ))}
      <p role="status" className={notice.error ? "error-text" : ""}>{msg(notice.text)}</p>
    </section>
  );
}
