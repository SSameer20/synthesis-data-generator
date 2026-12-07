import express from "express";
import { Agent } from "./agent/agent.js";
import { google_agent } from "./agent/gemini.js";

const app = express();
const agent = new Agent(google_agent);
const port = Number(process.env.PORT ?? 4000);

app.use(express.json());

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});
app.get("/api/model", async (_req, res) => {
  const result = await agent.invoke(
    "What would be a good company name for a company that makes colorful socks?",
  );
  res.json({ status: "ok", result });
});

app.listen(port, (error) => {
  if (error) throw error;
  console.log(`Server listening on http://localhost:${port}`);
});
