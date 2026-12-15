import { Chat } from "@/components/chat";
import { titled } from "@/lib/server-language";

export const generateMetadata = () => titled("Chat");

export default async function ConversationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Chat key={id} id={id} />;
}
