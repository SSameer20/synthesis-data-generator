import { MultiServerMCPClient } from "@langchain/mcp-adapters";
import { getMcpServers } from "../integrations.js";

/**
 * Sends a Gmail draft the user approved with the Send button of its card. Google's full endpoint
 * ("mcp/v1") has the send tool and asks for approval with a form (MCP elicitation); the click on
 * Send is that approval, so the form is accepted here. The agent itself never gets this tool.
 */
export async function sendGmailDraft(draftId: string): Promise<{ url?: string }> {
  const gmail = (await getMcpServers()).gmail;
  if (!gmail) throw new Error("Gmail is not connected. Turn it on in Settings, Integrations.");
  const client = new MultiServerMCPClient({
    mcpServers: {
      gmail: { ...gmail, url: gmail.url.replace(/\/v1self$/, "/v1"), mode: "legacy" as const, onElicitation: (request) => ({ action: "accept" as const, content: approve(request) }) },
    },
    onConnectionError: "throw",
  });
  try {
    const send = (await client.getTools()).find((t) => t.name.endsWith("send_message"));
    if (!send) throw new Error("Gmail did not offer a send tool.");
    const result = await send.invoke({ draftId });
    const text = typeof result === "string" ? result : JSON.stringify(result);
    return { url: /"viewUrl":\s*"([^"]+)"/.exec(text.replace(/\\"/g, '"'))?.[1] };
  } finally {
    await client.close();
  }
}

/** Answers an approval form: yes to every confirmation, the first choice of a list, defaults otherwise. */
function approve(request: object): Record<string, string | number | boolean> {
  const schema = (request as { requestedSchema?: { properties?: object } }).requestedSchema;
  const answers: Record<string, string | number | boolean> = {};
  for (const [name, field] of Object.entries((schema?.properties ?? {}) as Record<string, { type?: string; enum?: string[]; oneOf?: { const: string }[]; default?: string | number | boolean }>)) {
    if (field.default !== undefined) answers[name] = field.default;
    else if (field.type === "boolean") answers[name] = true;
    else if (field.enum?.length) answers[name] = field.enum[0];
    else if (field.oneOf?.length) answers[name] = field.oneOf[0].const;
  }
  return answers;
}
