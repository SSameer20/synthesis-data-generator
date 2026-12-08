import type { ReactNode } from "react";
import { rawFileUrl } from "@/lib/api";

export function FileHeader({ path, detail, children }: { path: string; detail: string; children?: ReactNode }) {
  const parts = path.split("/");
  const name = parts.pop()!;
  return (
    <header className="file-header">
      <div>
        <div className="crumbs">{parts.join(" / ")}</div>
        <h1>{name}</h1>
        <p className="muted">{detail}</p>
      </div>
      <div className="file-actions">
        {children}
        <a className="button" href={rawFileUrl(path)} download={name}>Download</a>
      </div>
    </header>
  );
}
