"use client";

import { useI18n } from "@/lib/i18n";

/** Range, page buttons and a page number to type. `count` is the number of rows on this page. */
export function Pager({ page, pageSize, count, totalRows, onPage }: { page: number; pageSize: number; count: number; totalRows: number; onPage: (page: number) => void }) {
  const { tr, rich } = useI18n();
  const pages = Math.max(1, Math.ceil(totalRows / pageSize));
  const first = count ? (page - 1) * pageSize + 1 : 0;
  const go = (to: number) => onPage(Math.min(pages, Math.max(1, to)));
  return (
    <footer className="pager">
      <span className="muted">
        {tr("{range} of {total}", { range: `${first.toLocaleString("en")}–${(first ? first + count - 1 : 0).toLocaleString("en")}`, total: totalRows.toLocaleString("en") })}
      </span>
      <button className="button" disabled={page <= 1} onClick={() => go(1)}>{tr("First")}</button>
      <button className="button" disabled={page <= 1} onClick={() => go(page - 1)}>{tr("Previous")}</button>
      <form
        key={page}
        className="page-jump"
        onSubmit={(e) => {
          e.preventDefault();
          go(Math.floor(Number(new FormData(e.currentTarget).get("page"))) || 1);
        }}
      >
        <label>{rich("Page {input} of {n}", { input: <input name="page" inputMode="numeric" defaultValue={page} aria-label={tr("Page, of {n}", { n: pages })} size={Math.max(2, String(pages).length)} />, n: pages.toLocaleString("en") })}</label>
      </form>
      <button className="button" disabled={page >= pages} onClick={() => go(page + 1)}>{tr("Next")}</button>
      <button className="button" disabled={page >= pages} onClick={() => go(pages)}>{tr("Last")}</button>
    </footer>
  );
}
