import { createAgent } from "langchain";
import { web_tools } from "../tools/tools.js";

export const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-6-luna";

export const openai_agent = createAgent({
  model: `openai:${OPENAI_MODEL}`,
  tools: Object.values(web_tools),
  systemPrompt: "You are a helpful assistant. Be concise and accurate.",
});
