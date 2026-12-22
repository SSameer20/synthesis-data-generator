import { MultiServerMCPClient } from "@langchain/mcp-adapters";
import { createAgent } from "langchain";
import { activeIntegrationNames, getMcpServers } from "../integrations.js";
import { withAppFiles, type Email } from "./app-files.js";
import { createChatModel } from "./model.js";

/** Names of the connected integrations, for the intake prompt. */
export const usableIntegrations = activeIntegrationNames;

const SYSTEM = () => `You act in the user's connected tools on their behalf, through the tools of their MCP servers. Today is ${new Date().toISOString().slice(0, 10)}.
- To write, draft or prepare an email, create a draft. You cannot send: the user sends a draft with the Send button on its card in the chat. When asked to send one or more drafts, look them up (list_drafts, or get_draft for one) so their cards appear, never change a draft unless the user asks for that change, and tell them to press Send on a card, or Send all for several.
- The PDF reports of tagged export (ETL) jobs are attached to emails by the app on its own; never say a report is missing. Pass exportReports: [] only if the user says not to attach it.
- Write complete emails: a subject, a greeting, a clear body and a sign-off.
- Put the email text in htmlBody as simple HTML (<p>, <ul>/<li>, <b>), and the same text without tags in body. Make key details bold with <b>: names, dates, deadlines, numbers, statuses, job and table names, and what you ask the reader to do. Bold a few words per paragraph, not whole sentences.
- The chat shows every email you write as a card with its recipients, subject, body and attachments. So do not repeat them: reply in one or two sentences with what you did, marking key details with **bold**. Never invent an email address: if none is given, ask for it.
- After acting, say in one or two sentences what you did, then show the key details (for an email: subject and body; for a Jira issue: its key and summary).
- If a tool fails, say what went wrong in plain words. If it says the token is invalid or expired, tell the user to sign in again in Settings, Integrations.`;

/** Runs a request with the tools of every connected MCP server and returns the reply text. */
export async function runIntegrationAgent(request: string, earlier: { role: "user" | "assistant"; text: string }[], jobs: string[] = []): Promise<{ text: string; emails: Email[] }> {
  const emails: Email[] = [];
  const servers = await getMcpServers();
  if (!Object.keys(servers).length) return { text: "No integration is turned on. Connect one in Settings, Integrations.", emails };
  // A server that cannot be reached is skipped, so the others still work.
  const client = new MultiServerMCPClient({ mcpServers: servers, onConnectionError: "ignore" });
  try {
    const tools = withAppFiles(await client.getTools(), {
      jobs,
      // One card per draft: a later read or update of the same draft replaces its card.
      onEmail: (email) => {
        const same = email.draftId ? emails.findIndex((e) => e.draftId === email.draftId) : -1;
        if (same < 0) emails.push(email);
        else emails[same] = { ...email, attachments: email.attachments.length ? email.attachments : emails[same].attachments };
      },
    });
    if (!tools.length) return { text: "Could not reach the connected integrations. Try signing in again in Settings, Integrations.", emails };
    const agent = createAgent({ model: (await createChatModel(request, undefined, true)).model, tools, systemPrompt: SYSTEM() });
    const result = await agent.invoke({
      messages: [...earlier.slice(-6).map((m) => ({ role: m.role, content: m.text })), { role: "user" as const, content: request }],
    });
    return { text: result.messages.at(-1)?.text || "Done.", emails };
  } finally {
    await client.close();
  }
}
