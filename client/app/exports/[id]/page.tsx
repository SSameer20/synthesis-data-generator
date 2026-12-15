import { ExportView } from "@/components/export-view";
import { titled } from "@/lib/server-language";

export const generateMetadata = () => titled("Export");

export default async function ExportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ExportView key={id} id={id} />;
}
