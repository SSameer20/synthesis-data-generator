"use client";

import { useEffect, useState } from "react";
import { getTable, type TablePage } from "@/lib/api";
import { FileHeader } from "./file-header";

const isNumeric = (value: string) => /^-?\d+(\.\d+)?$/.test(value);

export function TablePreview({ path }: { path: string }) {
  const [query, setQuery] = useState({ page: 1, search: "" });
  const [data, setData] = useState<TablePage | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    // Short delay so typing in the search box does not send a request per key.
    const timer = setTimeout(async () => {
      try {
        const page = await getTable(path, query.page, query.search, abort.signal);
        setData(page);
        setError("");
      } catch (e) {
        if (!abort.signal.aborted) setError(e instanceof Error ? e.message : String(e));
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

  return (
    <section className="file-view">
      <FileHeader
        path={path}
        detail={data ? `${data.totalRows.toLocaleString("en")} ${query.search ? "matching rows" : "rows"}, ${data.columns.length} columns` : "Loading"}
      />
      <input
        className="search"
        type="search"
        placeholder="Search rows"
        aria-label="Search rows"
        value={query.search}
        onChange={(e) => setQuery({ page: 1, search: e.target.value })}
      />
      {error && <p className="notice error">{error}</p>}
      {data && (
        <>
          {/* The key resets the scroll position on a new page. */}
          <div className="table-wrap" key={data.page} tabIndex={0} aria-label="Table data">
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
            {data.rows.length === 0 && <p className="empty">No matching rows.</p>}
          </div>
          <footer className="pager">
            <span className="muted">
              {first.toLocaleString("en")}–{(first ? first + data.rows.length - 1 : 0).toLocaleString("en")} of {data.totalRows.toLocaleString("en")}
            </span>
            <button className="button" disabled={query.page <= 1} onClick={() => setQuery({ ...query, page: query.page - 1 })}>Previous</button>
            <button className="button" disabled={query.page >= pages} onClick={() => setQuery({ ...query, page: query.page + 1 })}>Next</button>
          </footer>
        </>
      )}
    </section>
  );
}
