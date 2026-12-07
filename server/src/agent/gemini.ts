import { ChatGoogle } from "@langchain/google";

const model = new ChatGoogle("gemini-3.1-flash-lite");

export async function agent() {
  const res = await model.invoke([["human", "How are you ? reply in 2 words"]]);
  const result = { content: res.text, tokens: res.usage_metadata?.total_tokens };
  return result;
}
