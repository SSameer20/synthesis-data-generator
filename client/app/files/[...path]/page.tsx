import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { LogPreview } from "@/components/log-preview";
import { SchemaPreview } from "@/components/schema-preview";
import { TablePreview } from "@/components/table-preview";

type Props = { params: Promise<{ path: string[] }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await params).path.map(decodeURIComponent).join(" / ") };
}

export default async function FilePage({ params }: Props) {
  const path = (await params).path.map(decodeURIComponent).join("/");
  const Preview = path.endsWith(".csv") ? TablePreview : path.endsWith(".json") ? SchemaPreview : path.endsWith(".jsonl") ? LogPreview : notFound();
  // Back to the version page, or the project page for project-level files such as logs.
  const [project, folder] = path.split("/");
  const version = /^v\d+$/.test(folder) ? folder : undefined;
  const back = `/project/${encodeURIComponent(project)}${version ? `/data/${version}` : ""}`;
  return (
    <div className="page file-page">
      <BackLink href={back} label={version ? `${project} / ${version}` : project} />
      <Preview key={path} path={path} />
    </div>
  );
}
