import { tool } from "langchain";
import * as z from "zod";

export const search_web = tool(({ search }) => `Found results for '${search}'`, {
  name: "search_database",
  description: "Search the customer database for records matching the query.",
  schema: z.object({ search: z.string().describe("Search terms to look for") }),
});
