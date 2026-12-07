import { createAgent } from "langchain";
import { web_tools } from "../tools/tools.js";

export const google_agent = createAgent({
  model: "google:gemini-3.1-flash-lite",
  tools: Object.values(web_tools),
  systemPrompt: "You are a helpful assistant. Be concise and accurate.",
});
