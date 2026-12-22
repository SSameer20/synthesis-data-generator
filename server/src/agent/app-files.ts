import type { StructuredToolInterface } from "@langchain/core/tools";
import type { JsonSchema7Type } from "@langchain/core/utils/json_schema";
import { tool } from "langchain";
import { getExport, listAllExports } from "../etl/exports.js";
import { exportReport } from "../etl/report.js";

/** An MCP tool's JSON schema, as the adapters give it. */
interface JsonSchema {
  properties?: Record<string, unknown>;
  [key: string]: unknown;
}

/** An email an MCP tool wrote, shown in the chat as a card. */
export interface Email {
  status: "draft" | "sent";
  to: string[];
  cc?: string[];
  subject: string;
  /** Plain text with **bold** marks for the key details. */
  body: string;
  attachments: string[];
  /** Opens it in the mail app. */
  url?: string;
  /** A draft's Gmail id, so the Send button of its card can send it. */
  draftId?: string;
}

export interface AppContext {
  /** Export jobs tagged in the request: their PDF reports are attached unless the agent passes an empty list. */
  jobs: string[];
  onEmail: (email: Email) => void;
}

/** File name of a job's report, the same as the download's. */
const reportName = (name: string) => `${name.replace(/[^\w.-]+/g, "-")}-report.pdf`;

/** A job by id, or by name as the user tags it in the chat (newest first). */
function findJob(ref: string) {
  const wanted = ref.trim().replace(/^@/, "").toLowerCase();
  const byId = getExport(ref.trim());
  if (byId) return byId;
  const summary = listAllExports().find((j) => j.name.toLowerCase() === wanted);
  return summary && getExport(summary.id);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };

/** Simple email HTML as text with **bold** marks, for the card. */
export function htmlToText(html: string): string {
  return html
    .replace(/<\s*(b|strong)\b[^>]*>([\s\S]*?)<\/\s*\1\s*>/gi, (_, _tag, inner: string) => `**${inner.replace(/<[^>]+>/g, "").trim()}**`)
    .replace(/<\s*li\b[^>]*>/gi, "\n• ")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/\s*(p|div|h\d|ul|ol)\s*>/gi, "\n\n")
    .replace(/<\/\s*(li|tr)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => ENTITIES[e])
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : typeof value === "string" && value ? value.split(/\s*,\s*/) : []);

/** Tools that write an email, by their MCP name (Gmail: create_draft, update_draft, send_message, reply, forward). */
const EMAIL_TOOL = /(create_draft|update_draft|send_message|send_email|reply|forward)$/;

/**
 * Wraps MCP tools with what only the app can do:
 * - tools with an `attachments` list of base64 files get `exportReports`: the app makes those PDF
 *   reports in memory and attaches them, so a PDF never passes through the model;
 * - tools that write an email report it, so the chat can show it as a card.
 */
export function withAppFiles(tools: StructuredToolInterface[], context: AppContext): StructuredToolInterface[] {
  return tools.map((original) => {
    const schema = original.schema as JsonSchema;
    const takesFiles = !!schema?.properties?.attachments;
    const writesEmail = EMAIL_TOOL.test(original.name);
    if (!takesFiles && !writesEmail) return original;
    const extended: JsonSchema = takesFiles
      ? {
          ...schema,
          properties: {
            ...schema.properties,
            exportReports: {
              type: "array",
              items: { type: "string" },
              description: `Names of export (ETL) jobs whose PDF report to attach; the app makes and attaches them. Use this for job reports, never attachments.${context.jobs.length ? ` Left out, the reports of the tagged jobs (${context.jobs.join(", ")}) are attached; pass [] for none.` : ""}`,
            },
          },
        }
      : schema;
    return tool(
      async (input: Record<string, unknown>) => {
        const { exportReports, ...args } = input as { exportReports?: string[] } & Record<string, unknown>;
        const reports = takesFiles ? exportReports ?? context.jobs : [];
        if (reports.length) {
          const files = [];
          for (const ref of reports) {
            const job = findJob(ref);
            if (!job) return `No export job named "${ref}". Nothing was created; check the job name.`;
            files.push({ filename: reportName(job.name), mimeType: "application/pdf", content: (await exportReport(job)).toString("base64") });
          }
          args.attachments = [...((args.attachments as unknown[]) ?? []), ...files];
        }
        const result = await original.invoke(args);
        if (writesEmail) {
          const text = typeof result === "string" ? result : JSON.stringify(result);
          const html = typeof args.htmlBody === "string" ? args.htmlBody : "";
          context.onEmail({
            status: /draft/.test(original.name) ? "draft" : "sent",
            to: list(args.to),
            ...(list(args.cc).length && { cc: list(args.cc) }),
            subject: String(args.subject ?? ""),
            body: html ? htmlToText(html) : String(args.body ?? ""),
            attachments: ((args.attachments as { filename?: string }[]) ?? []).map((a) => a.filename ?? "attachment"),
            url: /"viewUrl":\s*"([^"]+)"/.exec(text.replace(/\\"/g, '"'))?.[1],
            ...(/draft/.test(original.name) && { draftId: /"id":\s*"([^"]+)"/.exec(text.replace(/\\"/g, '"'))?.[1] ?? (typeof args.draftId === "string" ? args.draftId : undefined) }),
          });
        }
        return result;
      },
      { name: original.name, description: original.description, schema: extended as JsonSchema7Type },
    ) as unknown as StructuredToolInterface;
  });
}
