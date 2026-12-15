"use client";

import { useI18n } from "@/lib/i18n";
import { Link, useSetLanguage } from "@/lib/navigation";
import { Icon, Logo } from "./icons";

const CUSTOMERS = [
  ["1", "Alyson Howell", "Gold"],
  ["2", "Toby Pollich", "Silver"],
  ["3", "Kaya Spinka", "Bronze"],
];
const ORDERS = [
  ["5001", "2", "84.20", "shipped"],
  ["5002", "1", "129.00", "delivered"],
  ["5003", "2", "42.75", "processing"],
];

/** `/`: one hero section that says what the app does and leads into it. */
export function Landing() {
  const { language, tr } = useI18n();
  const setLanguage = useSetLanguage();
  const other = language === "ar" ? "en" : "ar";

  return (
    <div className="landing">
      <header className="landing-head">
        <span className="landing-brand"><span className="brand-mark"><Logo /></span>Synthesis</span>
        <nav aria-label={tr("Main")}>
          <button type="button" className="button ghost" lang={other} onClick={() => setLanguage(other)}>{other === "ar" ? "العربية" : "English"}</button>
          <Link href="/new" className="button">{tr("Open the app")}</Link>
        </nav>
      </header>

      <main className="landing-hero">
        <div className="landing-copy">
          <h1>{tr("Realistic test data from a short description")}</h1>
          <p>{tr("Say what you need or add your schema. Synthesis creates related tables you can check, download as CSV or export to your database.")}</p>
          <div className="landing-actions">
            <Link href="/new" className="button primary large with-icon">{tr("Generate data")}<Icon name="send" className="forward" /></Link>
            <Link href="/settings" className="button large">{tr("Set up a model")}</Link>
          </div>
        </div>

        <figure className="landing-example" aria-label={tr("Example: a request and the two related tables it creates")}>
          <p className="landing-prompt" dir="auto">{tr("Online shop with customers and their orders")}</p>
          <div className="landing-tables" dir="ltr" lang="en">
            <SampleTable name="customers" columns={["id", "name", "tier"]} rows={CUSTOMERS} linked={0} />
            <SampleTable name="orders" columns={["id", "customer_id", "total", "status"]} rows={ORDERS} linked={1} />
          </div>
        </figure>
      </main>
    </div>
  );
}

/** The linked column is marked, so the relation between both tables can be seen. */
function SampleTable({ name, columns, rows, linked }: { name: string; columns: string[]; rows: string[][]; linked: number }) {
  return (
    <div className="sample-table">
      <p><Icon name="table" />{name}</p>
      <table>
        <thead><tr>{columns.map((c, i) => <th key={c} className={i === linked ? "linked" : ""}>{c}</th>)}</tr></thead>
        <tbody>{rows.map((row) => <tr key={row[0]}>{row.map((cell, i) => <td key={i} className={i === linked ? "linked" : ""}>{cell}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}
