import { formatBytes, type CapacityCheck } from "@/lib/api";

/** Expected storage vs available storage, from the SQL agent's check before inserting. */
export function CapacityCard({ capacity }: { capacity: CapacityCheck }) {
  const { expectedBytes, availableBytes, diskBytes, ok } = capacity;
  const known = availableBytes !== undefined;
  const share = known && availableBytes > 0 ? Math.min(100, (expectedBytes / availableBytes) * 100) : 100;
  const rows = capacity.tables.reduce((n, t) => n + t.rows, 0);
  return (
    <div className={`capacity-card ${!ok ? "short" : known ? "fits" : "unknown"}`}>
      <div className="capacity-head">
        <strong>Storage check</strong>
        <span className={`badge ${!ok ? "red" : known ? "green" : "amber"}`}>{!ok ? "Not enough space" : known ? "Fits" : "Free space unknown"}</span>
      </div>
      <dl className="capacity-figures">
        <div><dt>Expected</dt><dd>{formatBytes(expectedBytes)}<span className="muted"> · {rows.toLocaleString("en")} rows</span></dd></div>
        <div><dt>Available</dt><dd>{known ? formatBytes(availableBytes) : "Unknown"}{diskBytes !== undefined && <span className="muted"> free on a {formatBytes(diskBytes)} disk</span>}</dd></div>
        {capacity.shortfallBytes !== undefined && <div><dt>Short by</dt><dd className="error-text">{formatBytes(capacity.shortfallBytes)}</dd></div>}
      </dl>
      {known && (
        <div className="capacity-bar" role="meter" aria-label="Expected storage as a share of available storage" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share)}>
          <span style={{ width: `${share}%` }} />
        </div>
      )}
      <p className="hint">
        {!ok ? "Nothing was inserted. Free space on the database server, move it to a bigger disk, or export fewer rows."
          : known ? `Database now ${formatBytes(capacity.databaseBytes)}${capacity.freedBytes ? `; ${formatBytes(capacity.freedBytes)} freed by tables that are replaced` : ""}. Measured from ${capacity.measuredBy}.`
          : `The server did not report its free space: ${capacity.measuredBy}. Make sure it has at least ${formatBytes(expectedBytes)} free.`}
      </p>
      <details>
        <summary>Per table</summary>
        <ul className="capacity-tables">
          {capacity.tables.map((t) => <li key={t.name}><code>{t.name}</code><span className="muted">{t.rows.toLocaleString("en")} rows · {formatBytes(t.bytes)}</span></li>)}
        </ul>
      </details>
    </div>
  );
}
