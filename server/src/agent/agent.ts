import { createAgent } from "langchain";
import { web_tools } from "../tools/tools.js";
import { createChatModel } from "./model.js";

/** Sends a single user prompt to the general assistant and returns the final reply text. */
export async function askAssistant(prompt: string): Promise<string> {
  const agent = createAgent({
    model: (await createChatModel(prompt)).model,
    tools: Object.values(web_tools),
    systemPrompt: "You are a helpful assistant. Be concise and accurate.",
  });
  const result = await agent.invoke({ messages: [{ role: "user", content: prompt }] });
  return result.messages.at(-1)?.text ?? "";
}
