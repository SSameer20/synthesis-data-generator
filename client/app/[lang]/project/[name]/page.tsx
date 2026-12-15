import type { Metadata } from "next";
import { ProjectView } from "@/components/project-view";

type Props = { params: Promise<{ name: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: decodeURIComponent((await params).name) };
}

export default async function ProjectPage({ params }: Props) {
  const name = decodeURIComponent((await params).name);
  return <ProjectView key={name} name={name} />;
}
