import { GenerationJobView } from "@/components/generation-job-view";

export default async function GenerationJobPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <GenerationJobView key={id} id={id} />;
}
