"use client";

import { useEffect, useState } from "react";
import { getSchema, type Schema } from "@/lib/api";
import { FileHeader } from "./file-header";

type Column = Schema["tables"][number]["columns"][number];

function describeRules(c: Column): string {
  const rules = [
    c.allowedValues?.join(", "),
    c.template,
    c.min && c.max ? `${c.min} to ${c.max}` : c.min ? `from ${c.min}` : c.max ? `up to ${c.max}` : null,
    c.notBefore && `not before ${c.notBefore}`,
    c.type === "string" && !c.primaryKey && !c.references && !c.allowedValues && !c.template && "free text",
    c.nullable && "nullable",
  ];
  return rules.filter(Boolean).join("; ");
}

export function SchemaPreview({ path }: { path: string }) {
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
      <FileHeader path={path} detail={schema ? `${schema.tables.length} tables` : "Loading"} />
      {error && <p className="notice error">{error}</p>}
      {schema?.tables.map((table) => (
        <div className="schema-table" key={table.name}>
          <h2>{table.name} <span className="muted">{table.rows.toLocaleString("en")} rows</span></h2>
          <div className="table-wrap">
            <table className="schema">
              <thead><tr><th>Column</th><th>Type</th><th>Key</th><th>Rules</th></tr></thead>
              <tbody>
                {table.columns.map((c) => (
                  <tr key={c.name}>
                    <td title={c.description}>{c.name}</td>
                    <td className="muted">{c.type}</td>
                    <td>{c.primaryKey ? "Primary" : c.references ? `→ ${c.references}` : c.unique ? "Unique" : ""}</td>
                    <td className="rules">{describeRules(c)}</td>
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
