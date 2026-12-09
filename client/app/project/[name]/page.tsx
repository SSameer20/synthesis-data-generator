import { ProjectView } from "@/components/project-view";

export default async function ProjectPage({ params }: { params: Promise<{ name: string }> }) {
  const name = decodeURIComponent((await params).name);
  return <ProjectView key={name} name={name} />;
}
