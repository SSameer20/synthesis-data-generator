import type { Metadata } from "next";
import { ExportView } from "@/components/export-view";

export const metadata: Metadata = { title: "Export" };

export default async function ExportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ExportView key={id} id={id} />;
}
