"use client";

import type { Activity } from "@/lib/api";
import { formatDuration } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { Link } from "@/lib/navigation";
import { Icon } from "./icons";

const AGENTS: Record<string, string> = { sql: "SQL agent", etl: "ETL agent" };

/** Tool and LLM calls of one job. */
export function ActivityList({ activity, open, logHref, durationMs }: { activity: Activity[]; open?: boolean; logHref: string; durationMs?: number }) {
  const { tr } = useI18n();
  if (!activity.length) return null;
  const tokens = activity.reduce((n, a) => n + (a.tokens ?? 0), 0);
  return (
    <details className="activity" open={open || undefined}>
      <summary>
        <Icon name="chevron" className="chevron" />
        <span>{tr("{steps} steps, {tokens} tokens", { steps: activity.length, tokens: tokens.toLocaleString("en") })}</span>
        {durationMs !== undefined && <bdi>{formatDuration(durationMs)}</bdi>}
      </summary>
      <ol dir="ltr">
        {activity.map((a, i) => (
          <li key={i}>
            <span className={`badge ${a.error ? "red" : a.tool ? (a.agent === "sql" ? "amber" : "green") : "accent"}`}>{a.tool ?? "llm"}</span>
            <span className="activity-text">
              {a.event} <span className="muted">by {AGENTS[a.agent] ?? a.agent}</span>
              {a.params && <code>{JSON.stringify(a.params)}</code>}
              {a.error && <span className="error-text">{a.error}</span>}
            </span>
            <span className="muted">{a.tokens ? `${a.tokens.toLocaleString("en")} tokens` : ""}</span>
            <span className="muted">{a.durationMs !== undefined && formatDuration(a.durationMs)}</span>
          </li>
        ))}
      </ol>
      <Link href={logHref}>{tr("Open full log")}</Link>
    </details>
  );
}
