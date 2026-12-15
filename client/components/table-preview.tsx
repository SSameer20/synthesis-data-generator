"use client";

import { useEffect, useState } from "react";
import { getTable, type TablePage } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { FileHeader } from "./file-header";

const isNumeric = (value: string) => /^-?\d+(\.\d+)?$/.test(value);

export function TablePreview({ path }: { path: string }) {
  const { language, tr, msg, rich } = useI18n();
  const [query, setQuery] = useState({ page: 1, search: "" });
  const [data, setData] = useState<TablePage | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    // Short delay so typing in the search box does not send a request per key.
    const timer = setTimeout(async () => {
      try {
        const page = await getTable(path, query.page, query.search, abort.signal);
        setData(page);
        setError("");
      } catch (e) {
        if (!abort.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!abort.signal.aborted) setLoading(false);
      }
    }, query.search ? 200 : 0);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [path, query]);

  const pages = data ? Math.max(1, Math.ceil(data.totalRows / data.pageSize)) : 1;
  const first = data && data.totalRows > 0 ? (data.page - 1) * data.pageSize + 1 : 0;
  // Right-align amounts, but not ids: those are labels.
  const numeric = data?.columns.map((c, i) => !/(^|_)id$/.test(c) && data.rows.every((row) => row[i] === "" || isNumeric(row[i]))) ?? [];

  const go = (page: number) => setQuery({ ...query, page: Math.min(pages, Math.max(1, page)) });

  // Nothing to search or download.
  if (error && !data) {
    return (
      <section className="file-view empty-state">
        <h1>{path.split("/").pop()}</h1>
        <p className="notice error">{msg(error)}</p>
      </section>
    );
  }

  return (
    <section className="file-view">
      <FileHeader
        path={path}
        detail={data ? [tr(query.search ? "{n} matching rows" : "{n} rows", { n: data.totalRows.toLocaleString("en") }), tr("{n} columns", { n: data.columns.length })].join(language === "ar" ? "، " : ", ") : tr("Loading")}
      />
      <div className="table-tools">
      <input
        className="search"
        type="search"
        placeholder={tr("Search rows")}
        dir="auto"
        aria-label={tr("Search rows")}
        value={query.search}
        onChange={(e) => setQuery({ page: 1, search: e.target.value })}
      />
      <span className="muted" role="status">{loading && <><span className="spinner inline" /> {tr(query.search ? "Searching" : "Loading")}</>}</span>
      </div>
      {error && <p className="notice error">{msg(error)}</p>}
      {data && (
        <>
          {/* The key resets the scroll position on a new page. */}
          <div className={`table-wrap ${loading ? "stale" : ""}`} key={data.page} tabIndex={0} dir="ltr" aria-label={tr("Table data")}>
            <table>
              <thead>
                <tr>{data.columns.map((c, i) => <th key={c} className={numeric[i] ? "number" : ""}>{c}</th>)}</tr>
              </thead>
              <tbody>
                {data.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, i) => (
                      <td key={i} className={numeric[i] ? "number" : ""} title={cell}>
                        {cell || <span className="null">null</span>}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {data.rows.length === 0 && <p className="empty">{tr("No matching rows.")}</p>}
          </div>
          <footer className="pager">
            <span className="muted">
              {tr("{range} of {total}", { range: `${first.toLocaleString("en")}–${(first ? first + data.rows.length - 1 : 0).toLocaleString("en")}`, total: data.totalRows.toLocaleString("en") })}
            </span>
            <button className="button" disabled={query.page <= 1} onClick={() => go(1)}>{tr("First")}</button>
            <button className="button" disabled={query.page <= 1} onClick={() => go(query.page - 1)}>{tr("Previous")}</button>
            <form
              key={query.page}
              className="page-jump"
              onSubmit={(e) => {
                e.preventDefault();
                go(Math.floor(Number(new FormData(e.currentTarget).get("page"))) || 1);
              }}
            >
              <label>{rich("Page {input} of {n}", { input: <input name="page" inputMode="numeric" defaultValue={query.page} aria-label={tr("Page, of {n}", { n: pages })} size={Math.max(2, String(pages).length)} />, n: pages.toLocaleString("en") })}</label>
            </form>
            <button className="button" disabled={query.page >= pages} onClick={() => go(query.page + 1)}>{tr("Next")}</button>
            <button className="button" disabled={query.page >= pages} onClick={() => go(pages)}>{tr("Last")}</button>
          </footer>
        </>
      )}
    </section>
  );
}
