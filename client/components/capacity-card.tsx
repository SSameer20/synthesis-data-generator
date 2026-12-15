"use client";

import { formatBytes, type CapacityCheck } from "@/lib/api";
import { useI18n } from "@/lib/i18n";

const DECISION = {
  safe: { label: "Safe to insert", badge: "green" },
  warn: { label: "Warning", badge: "amber" },
  reject: { label: "Rejected: not enough space", badge: "red" },
} as const;

/** Required vs available storage, decided in code by the provider's capacity tools before inserting. */
export function CapacityCard({ capacity }: { capacity: CapacityCheck }) {
  const { tr } = useI18n();
  const { expectedBytes, availableBytes } = capacity;
  // Jobs saved before decisions existed only have ok.
  const decision = capacity.decision ?? (capacity.ok ? "safe" : "reject");
  const known = availableBytes !== undefined;
  const share = known && availableBytes > 0 ? Math.min(100, (expectedBytes / availableBytes) * 100) : 100;
  const rows = capacity.tables.reduce((n, t) => n + t.rows, 0);
  return (
    <div className={`capacity-card ${decision === "reject" ? "short" : decision}`}>
      <div className="capacity-head">
        <strong>{tr("Storage check")}</strong>
        <span className={`badge ${DECISION[decision].badge}`}>{tr(DECISION[decision].label)}</span>
      </div>
      <dl className="capacity-figures">
        <div><dt>{tr("Required")}</dt><dd><bdi>{formatBytes(expectedBytes)}</bdi><span className="muted"> · {tr("{n} rows", { n: rows.toLocaleString("en") })}</span></dd></div>
        <div><dt>{tr("Available")}</dt><dd>{known ? <bdi>{formatBytes(availableBytes)}</bdi> : tr("Unknown")}</dd></div>
        {capacity.databaseBytes !== undefined && <div><dt>{tr("Database now")}</dt><dd><bdi>{formatBytes(capacity.databaseBytes)}</bdi></dd></div>}
        {capacity.shortfallBytes !== undefined && <div><dt>{tr("Short by")}</dt><dd className="error-text"><bdi>{formatBytes(capacity.shortfallBytes)}</bdi></dd></div>}
      </dl>
      {known && (
        <div className="capacity-bar" role="meter" aria-label={tr("Required storage as a share of available storage")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share)}>
          <span style={{ width: `${share}%` }} />
        </div>
      )}
      <p className="hint" dir="auto">{capacity.summary}</p>
      <details>
        <summary>{tr("Limits, tools and tables")}</summary>
        <ul className="capacity-tables">
          {(capacity.limits ?? []).map((l, i) => <li key={`l${i}`}><span>{l.name}</span><bdi className="muted">{formatBytes(l.bytes)}</bdi></li>)}
          {(capacity.steps ?? []).map((s, i) => <li key={`s${i}`}><code>{s.tool}</code><span dir="auto" className={s.error ? "error-text" : "muted"}>{s.error ?? s.found}</span></li>)}
          {capacity.tables.map((t) => <li key={t.name}><code>{t.name}</code><span className="muted">{tr("{n} rows", { n: t.rows.toLocaleString("en") })} · <bdi>{formatBytes(t.bytes)}</bdi></span></li>)}
        </ul>
      </details>
    </div>
  );
}
