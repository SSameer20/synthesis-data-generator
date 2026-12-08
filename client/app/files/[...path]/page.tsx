import { notFound } from "next/navigation";
import { LogPreview } from "@/components/log-preview";
import { SchemaPreview } from "@/components/schema-preview";
import { TablePreview } from "@/components/table-preview";

export default async function FilePage({ params }: { params: Promise<{ path: string[] }> }) {
  const path = (await params).path.map(decodeURIComponent).join("/");
  const Preview = path.endsWith(".csv") ? TablePreview : path.endsWith(".json") ? SchemaPreview : path.endsWith(".jsonl") ? LogPreview : notFound();
  return <div className="page"><Preview key={path} path={path} /></div>;
}
