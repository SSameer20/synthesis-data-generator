"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { filePage, formatBytes, getInsights, type Breakdown, type Insights } from "@/lib/api";
import { domainInfo } from "@/lib/domains";
import { Icon } from "./icons";

/** Full up to 99,999, then short ("1.2M"), with the exact number in the tooltip. */
const short = (n: number, decimals = 0) =>
  n.toLocaleString("en", Math.abs(n) >= 100_000 ? { notation: "compact", maximumFractionDigits: 1 } : { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
const exact = (n: number, decimals = 0) => n.toLocaleString("en", { maximumFractionDigits: decimals });
const percent = (share: number) => (share > 0 && share < 0.01 ? "<1%" : `${Math.round(share * 100)}%`);

/** What a version is about and its key figures, read from its files. Adds nothing when they cannot be read. */
export function InsightCards({ project, version }: { project: string; version: string }) {
  const [insights, setInsights] = useState<Insights | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    setInsights(null);
    setFailed(false);
    getInsights(project, version, abort.signal).then(setInsights, () => !abort.signal.aborted && setFailed(true));
    return () => abort.abort();
  }, [project, version]);

  if (failed) return <p className="muted notice">Insights could not be loaded.</p>;
  if (!insights) {
    return (
      <div className="insights" aria-busy="true">
        <span className="sr-only" role="status">Loading insights</span>
        <div className="insight-figures">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton figure-skeleton" />)}</div>
      </div>
    );
  }

  const { name, icon } = domainInfo(insights.domain);
  const file = (table: string) => filePage(`${project}/${version}/${table}.csv`);
  return (
    <section className={`insights domain-${insights.domain}`} aria-label={`${name} insights`}>
      <header className="insights-head">
        <span className="domain-icon"><Icon name={icon} /></span>
        <h2>{name} insights</h2>
        <ul className="insight-facts">
          <li>{exact(insights.rows)} rows</li>
          <li>{formatBytes(insights.bytes)}</li>
          <li>{insights.relationships} {insights.relationships === 1 ? "relationship" : "relationships"}</li>
          <li title="Share of cells that have a value">{insights.completeness === 1 ? "100" : Math.min(99.9, insights.completeness * 100).toFixed(1)}% filled</li>
        </ul>
      </header>
      {insights.figures.length > 0 && (
        <div className="insight-figures">
          {insights.figures.map((f) => (
            <Link key={f.label} href={file(f.table)} className="figure-card" title={`${exact(f.value, f.decimals)} from ${f.source}`}>
              <span className="figure-label">{f.label}</span>
              <span className="figure-value">{short(f.value, f.decimals)}</span>
              <span className="muted figure-source ellipsis">{f.source}</span>
            </Link>
          ))}
        </div>
      )}
      {insights.breakdowns.length > 0 && (
        <div className="insight-breakdowns">
          {insights.breakdowns.map((b) => <BreakdownCard key={`${b.table}.${b.column}`} breakdown={b} />)}
        </div>
      )}
    </section>
  );
}

function BreakdownCard({ breakdown: b }: { breakdown: Breakdown }) {
  const most = Math.max(...b.items.map((i) => i.count));
  return (
    <figure className="breakdown-card">
      <figcaption>
        <span className="figure-label">{b.label}</span>
        <span className="muted figure-source ellipsis">{b.table}.{b.column}</span>
      </figcaption>
      <ul>
        {b.items.map((i) => (
          <li key={i.value} title={`${i.value}: ${exact(i.count)} of ${exact(b.total)} rows`}>
            <span className="ellipsis">{i.value.replaceAll("_", " ")}</span>
            <span className="bar-track" aria-hidden="true"><span style={{ width: `${(i.count / most) * 100}%` }} /></span>
            <span className="bar-value">{percent(i.count / b.total)}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}
