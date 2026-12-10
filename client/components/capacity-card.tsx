import { formatBytes, type CapacityCheck } from "@/lib/api";

const DECISION = {
  safe: { label: "Safe to insert", badge: "green" },
  warn: { label: "Warning", badge: "amber" },
  reject: { label: "Rejected: not enough space", badge: "red" },
} as const;

/** Required vs available storage, decided in code by the provider's capacity tools before inserting. */
export function CapacityCard({ capacity }: { capacity: CapacityCheck }) {
  const { expectedBytes, availableBytes } = capacity;
  // Jobs saved before decisions existed only have ok.
  const decision = capacity.decision ?? (capacity.ok ? "safe" : "reject");
  const known = availableBytes !== undefined;
  const share = known && availableBytes > 0 ? Math.min(100, (expectedBytes / availableBytes) * 100) : 100;
  const rows = capacity.tables.reduce((n, t) => n + t.rows, 0);
  return (
    <div className={`capacity-card ${decision === "reject" ? "short" : decision}`}>
      <div className="capacity-head">
        <strong>Storage check</strong>
        <span className={`badge ${DECISION[decision].badge}`}>{DECISION[decision].label}</span>
      </div>
      <dl className="capacity-figures">
        <div><dt>Required</dt><dd>{formatBytes(expectedBytes)}<span className="muted"> · {rows.toLocaleString("en")} rows</span></dd></div>
        <div><dt>Available</dt><dd>{known ? formatBytes(availableBytes) : "Unknown"}</dd></div>
        {capacity.databaseBytes !== undefined && <div><dt>Database now</dt><dd>{formatBytes(capacity.databaseBytes)}</dd></div>}
        {capacity.shortfallBytes !== undefined && <div><dt>Short by</dt><dd className="error-text">{formatBytes(capacity.shortfallBytes)}</dd></div>}
      </dl>
      {known && (
        <div className="capacity-bar" role="meter" aria-label="Required storage as a share of available storage" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share)}>
          <span style={{ width: `${share}%` }} />
        </div>
      )}
      <p className="hint">{capacity.summary}</p>
      <details>
        <summary>Limits, tools and tables</summary>
        <ul className="capacity-tables">
          {(capacity.limits ?? []).map((l, i) => <li key={`l${i}`}><span>{l.name}</span><span className="muted">{formatBytes(l.bytes)}</span></li>)}
          {(capacity.steps ?? []).map((s, i) => <li key={`s${i}`}><code>{s.tool}</code><span className={s.error ? "error-text" : "muted"}>{s.error ?? s.found}</span></li>)}
          {capacity.tables.map((t) => <li key={t.name}><code>{t.name}</code><span className="muted">{t.rows.toLocaleString("en")} rows · {formatBytes(t.bytes)}</span></li>)}
        </ul>
      </details>
    </div>
  );
}
