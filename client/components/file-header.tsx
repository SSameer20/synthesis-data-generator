import { rawFileUrl } from "@/lib/api";

export function FileHeader({ path, detail }: { path: string; detail: string }) {
  const parts = path.split("/");
  const name = parts.pop()!;
  return (
    <header className="file-header">
      <div>
        <div className="crumbs">{parts.join(" / ")}</div>
        <h1>{name}</h1>
        <p className="muted">{detail}</p>
      </div>
      <a className="button" href={rawFileUrl(path)} download={name}>Download</a>
    </header>
  );
}
