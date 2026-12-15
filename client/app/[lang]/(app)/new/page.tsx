import { NewChat } from "@/components/new-chat";
import { titled } from "@/lib/server-language";

export const generateMetadata = () => titled("New chat");

export default function NewChatPage() {
  return <NewChat />;
}
