import { MultiServerMCPClient } from "@langchain/mcp-adapters";
import { createAgent } from "langchain";
import { activeIntegrationNames, getMcpServers } from "../integrations.js";
import { withAppFiles } from "./app-files.js";
import { createChatModel } from "./model.js";

/** Names of the connected integrations, for the intake prompt. */
export const usableIntegrations = activeIntegrationNames;

const SYSTEM = () => `You act in the user's connected tools on their behalf, through the tools of their MCP servers. Today is ${new Date().toISOString().slice(0, 10)}.
- To write, draft or prepare an email, create a draft. Send only when the user clearly says to send it now.
- For an email about a tagged export (ETL) job, attach its PDF report by passing the job name in exportReports, unless the user says not to.
- Write complete emails: a subject, a greeting, a clear body and a sign-off.
- Put the email text in htmlBody as simple HTML (<p>, <ul>/<li>, <b>), and the same text without tags in body. Make key details bold with <b>: names, dates, deadlines, numbers, statuses, job and table names, and what you ask the reader to do. Bold a few words per paragraph, not whole sentences.
- In your reply in the chat, mark the same key details with **bold**; labels such as **Subject:** and **Body:** too. Never invent an email address: if none is given, ask for it.
- After acting, say in one or two sentences what you did, then show the key details (for an email: subject and body; for a Jira issue: its key and summary).
- If a tool fails, say what went wrong in plain words. If it says the token is invalid or expired, tell the user to sign in again in Settings, Integrations.`;

/** Runs a request with the tools of every connected MCP server and returns the reply text. */
export async function runIntegrationAgent(request: string, earlier: { role: "user" | "assistant"; text: string }[]): Promise<string> {
  const servers = await getMcpServers();
  if (!Object.keys(servers).length) return "No integration is turned on. Connect one in Settings, Integrations.";
  // A server that cannot be reached is skipped, so the others still work.
  const client = new MultiServerMCPClient({ mcpServers: servers, onConnectionError: "ignore" });
  try {
    const tools = withAppFiles(await client.getTools());
    if (!tools.length) return "Could not reach the connected integrations. Try signing in again in Settings, Integrations.";
    const agent = createAgent({ model: (await createChatModel(request, undefined, true)).model, tools, systemPrompt: SYSTEM() });
    const result = await agent.invoke({
      messages: [...earlier.slice(-6).map((m) => ({ role: m.role, content: m.text })), { role: "user" as const, content: request }],
    });
    return result.messages.at(-1)?.text || "Done.";
  } finally {
    await client.close();
  }
}
