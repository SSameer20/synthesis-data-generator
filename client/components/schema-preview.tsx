"use client";

import { useEffect, useState } from "react";
import { getSchema, type Schema } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { FileHeader } from "./file-header";

type Column = Schema["tables"][number]["columns"][number];

function describeRules(c: Column, tr: ReturnType<typeof useI18n>["tr"]): string {
  const rules = [
    c.allowedValues?.join(", "),
    c.template,
    c.min && c.max ? tr("{a} to {b}", { a: c.min, b: c.max }) : c.min ? tr("from {a}", { a: c.min }) : c.max ? tr("up to {a}", { a: c.max }) : null,
    c.notBefore && tr("not before {a}", { a: c.notBefore }),
    c.type === "string" && !c.primaryKey && !c.references && !c.allowedValues && !c.template && tr("free text"),
    c.nullable && tr("nullable"),
  ];
  return rules.filter(Boolean).join("; ");
}

export function SchemaPreview({ path }: { path: string }) {
  const { tr, msg } = useI18n();
  const [schema, setSchema] = useState<Schema | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    getSchema(path, abort.signal).then(setSchema, (e) => {
      if (!abort.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    });
    return () => abort.abort();
  }, [path]);

  return (
    <section>
      <FileHeader path={path} detail={schema ? tr("{n} tables", { n: schema.tables.length }) : tr("Loading")} />
      {error && <p className="notice error">{msg(error)}</p>}
      {schema?.tables.map((table) => (
        <div className="schema-table" key={table.name}>
          <h2>{table.name} <span className="muted">{tr("{n} rows", { n: table.rows.toLocaleString("en") })}</span></h2>
          <div className="table-wrap">
            <table className="schema">
              <thead><tr><th>{tr("Column")}</th><th>{tr("Type")}</th><th>{tr("Key")}</th><th>{tr("Rules")}</th></tr></thead>
              <tbody>
                {table.columns.map((c) => (
                  <tr key={c.name}>
                    <td title={c.description}>{c.name}</td>
                    <td className="muted">{c.type}</td>
                    <td>{c.primaryKey ? tr("Primary") : c.references ? <bdi dir="ltr">→ {c.references}</bdi> : c.unique ? tr("Unique") : ""}</td>
                    <td className="rules">{describeRules(c, tr)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </section>
  );
}
