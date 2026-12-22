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

/**
 * MCP tools that take file attachments (Gmail drafts, and any later tool with an `attachments` list
 * of base64 files) get an extra `exportReports` field: the agent names export jobs, and the app makes
 * their PDF reports here, in memory, and attaches them. The PDF never passes through the model.
 */
export function withAppFiles(tools: StructuredToolInterface[]): StructuredToolInterface[] {
  return tools.map((original) => {
    const schema = original.schema as JsonSchema;
    if (!schema || typeof schema !== "object" || !schema.properties?.attachments) return original;
    const extended: JsonSchema = {
      ...schema,
      properties: {
        ...schema.properties,
        exportReports: {
          type: "array",
          items: { type: "string" },
          description: "Names of export (ETL) jobs whose PDF report to attach, as tagged in the chat. The app makes and attaches the PDFs: use this for job reports, never `attachments`.",
        },
      },
    };
    return tool(
      async (input: Record<string, unknown>) => {
        const { exportReports, ...args } = input as { exportReports?: string[]; attachments?: unknown[] };
        if (exportReports?.length) {
          const files = [];
          for (const ref of exportReports) {
            const job = findJob(ref);
            if (!job) return `No export job named "${ref}". Nothing was created; check the job name.`;
            files.push({ filename: reportName(job.name), mimeType: "application/pdf", content: (await exportReport(job)).toString("base64") });
          }
          args.attachments = [...(args.attachments ?? []), ...files];
        }
        return original.invoke(args);
      },
      { name: original.name, description: original.description, schema: extended as JsonSchema7Type },
    ) as unknown as StructuredToolInterface;
  });
}
