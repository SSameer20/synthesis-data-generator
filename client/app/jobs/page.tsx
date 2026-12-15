import { JobsView } from "@/components/jobs-view";
import { titled } from "@/lib/server-language";

export const generateMetadata = () => titled("Jobs");

export default function JobsPage() {
  return <JobsView />;
}
