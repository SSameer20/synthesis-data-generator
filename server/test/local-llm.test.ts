import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import * as z from "zod";

const dir = await mkdtemp(path.join(tmpdir(), "local-"));
process.env.API_CONFIG = path.join(dir, "api.config.json");
delete process.env.OPENAI_API_KEY;
const settings = await import("../src/settings.js");
const { askModel, extractJson } = await import("../src/pipeline/llm.js");

/** A stand-in for LM Studio and similar servers: answers with the queued replies and records the requests. */
const requests: { body: any; authorization?: string }[] = [];
const replies: (string | number)[] = [];
const server = createServer(async (req, res) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  res.setHeader("content-type", "application/json");
  if (req.url === "/api/version") return void res.writeHead(404).end("{}"); // not Ollama
  if (req.url === "/v1/models") return void res.end(JSON.stringify({ object: "list", data: [{ id: "qwen3:8b" }, { id: "llama3.2:latest" }] }));
  requests.push({ body: JSON.parse(text), authorization: req.headers.authorization });
  const reply = replies.shift()!;
  if (typeof reply === "number") return void res.writeHead(reply).end(JSON.stringify({ error: { message: "response_format is not supported" } }));
  res.setHeader("content-type", "text/event-stream");
  const send = (data: object) => res.write(`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 1, model: "qwen3:8b", ...data })}\n\n`);
  for (const content of reply.match(/[\s\S]{1,7}/g)!) send({ choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] });
  send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
  send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
  res.end("data: [DONE]\n\n");
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
  server.close();
  return rm(dir, { recursive: true });
});

const schema = z.object({ tool: z.enum(["retry", "stop"]).describe("Next tool"), reason: z.string() });

test("local server: addresses, model list and clear problems", async () => {
  for (const url of ["http://h:11434", "http://h:11434/", "http://h:11434/v1/", "http://h:11434/api"]) assert.equal(settings.toApiUrl(url), "http://h:11434/v1");
  assert.deepEqual(await settings.listLocalModels({ baseUrl }), ["qwen3:8b", "llama3.2:latest"]);
  assert.equal(await settings.findLocalProblem({ baseUrl, model: "llama3.2" }), undefined);
  assert.match((await settings.findLocalProblem({ baseUrl, model: "nope" }))!, /no model "nope"\. It has: qwen3:8b/);
  assert.match((await settings.findLocalProblem({ baseUrl: "http://127.0.0.1:1", model: "x" }))!, /No answer from/);
  assert.equal(settings.settingsInput.safeParse({ provider: "local", baseUrl: "file:///etc/passwd", model: "x" }).success, false);
  assert.equal(settings.settingsInput.safeParse({ provider: "local", baseUrl, model: "" }).success, false);
  assert.equal(settings.settingsInput.safeParse({ provider: "openai", apiKey: "short" }).success, false);
});

test("local model: cloud keys stay out, mistakes are sent back, thoughts are ignored", async () => {
  settings.saveSettings({ provider: "openai", apiKey: "cloud-secret-key" });
  assert.equal(settings.getPublicSettings().ready, true);
  settings.saveSettings({ provider: "local", baseUrl, model: "qwen3:8b" });
  assert.equal(settings.getPublicSettings().ready, true);

  replies.push('{"tool":"dance","reason":"fun"}', '<think>{"tool": maybe}</think>\n```json\n{"tool":"retry","reason":"timeout"}\n```');
  const usages: any[] = [];
  assert.deepEqual(await askModel(schema, "Pick a tool.", "It timed out.", (u) => usages.push(u)), { tool: "retry", reason: "timeout" });
  assert.equal(requests.length, 2);
  const [first, second] = requests;
  assert.equal(first.body.model, "qwen3:8b");
  assert.equal(first.body.response_format.type, "json_schema");
  assert.match(first.body.messages[0].content, /Pick a tool\.[\s\S]*"Next tool"/); // the schema is in the prompt too
  assert.match(second.body.messages.at(-1).content, /previous reply was not valid/);
  assert.doesNotMatch(JSON.stringify(requests), /cloud-secret/);
  assert.deepEqual(usages.at(-1), { model: "qwen3:8b", inputTokens: 20, outputTokens: 10 }); // both tries
});

test("local model: servers without response_format still work; useless replies end with a clear error", async () => {
  requests.length = 0;
  replies.push(400, '{"tool":"stop","reason":"done"}');
  assert.equal((await askModel(schema, "s", "u")).tool, "stop");
  assert.equal(requests[1].body.response_format, undefined);
  replies.push("no", "no", "no");
  await assert.rejects(askModel(schema, "s", "u"), /qwen3:8b did not give a usable reply after 3 tries/);
  assert.throws(() => extractJson("plain text"), /no JSON object/);
  settings.saveSettings({ provider: "local", baseUrl: "http://127.0.0.1:1", model: "x" });
  await assert.rejects(askModel(schema, "s", "u"), /did not answer\. Is its server running\?/);
});

test("thinking: only for complex reasoning, and only judged on what is asked now", async () => {
  const { needsThinking } = await import("../src/agent/ollama.js");
  for (const text of [
    "Optimize a complex SQL query", "Analyze a database failure", "Perform complex root-cause analysis", "Why did the export fail?",
    "Analyze why the tables failed to load", "Show me why batch 3 failed", "Troubleshoot the deadlock between these jobs", "What are the trade-offs of one table or two?",
    "Earlier messages:\nuser: list tables\n\nOpen request (later lines answer questions or correct earlier ones):\nwhy is this query so slow",
  ]) assert.equal(needsThinking(text), true, text);
  for (const text of [
    "", "hello", "List database tables", "Retrieve database schema", "Generate simple SQL", "Estimate database storage capacity", "Show 5 users from Austin",
    "Clinic with 300 patients, 20 doctors and 1,000 appointments", "Generate 500 incidents with a root cause and an error code", "I need a table of failed payments and why they failed",
    "Earlier messages:\nuser: why did the export fail?\n\nOpen request (later lines answer questions or correct earlier ones):\nthanks",
    'The request replies to this message from the generator: "You asked why a job failed."\n<request>\nhello\n</request>', 'Conversation to summarize:\n{"messages":[{"text":"why did this job fail?"}]}',
    "<request>\nAnalyze a database failure\n</request>", "Tables:\norders: 1/2 loaded\n\nLast tool result: run_queue: 1 batches loaded, 1 failed: connection reset",
  ]) assert.equal(needsThinking(text), false, text);
});

test("Ollama: its own API gets think as a boolean for every request; models that cannot think still answer", async () => {
  const bodies: any[] = [];
  let canThink = true;
  const ollama = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    if (req.url === "/api/version") return void res.end('{"version":"0.40.22"}');
    if (req.url !== "/api/chat") return void res.writeHead(404).end("{}");
    const body = JSON.parse(text);
    bodies.push(body);
    if (body.think && !canThink) return void res.writeHead(400).end('{"error":"\\"m\\" does not support thinking"}');
    const line = (data: object) => res.write(`${JSON.stringify({ model: "m", created_at: "2026-01-01T00:00:00Z", ...data })}\n`);
    if (body.think) line({ message: { role: "assistant", content: "", thinking: "hm {" }, done: false });
    line({ message: { role: "assistant", content: '{"tool":"retry",' }, done: false });
    line({ message: { role: "assistant", content: '"reason":"ok"}' }, done: false });
    line({ message: { role: "assistant", content: "" }, done: true, done_reason: "stop", prompt_eval_count: 7, eval_count: 3 });
    res.end();
  });
  await new Promise<void>((resolve) => ollama.listen(0, "127.0.0.1", resolve));
  try {
    settings.saveSettings({ provider: "local", baseUrl: `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`, model: "m" });
    const usages: any[] = [];
    const ask = (user: string) => askModel(schema, "s", user, (u) => usages.push(u));
    assert.deepEqual(await ask("List database tables"), { tool: "retry", reason: "ok" });
    assert.deepEqual(await ask("Analyze a database failure"), { tool: "retry", reason: "ok" });
    assert.deepEqual(bodies.map((b) => b.think), [false, true]);
    assert.equal(bodies[0].format.type, "object");
    assert.deepEqual(usages, [{ model: "m", inputTokens: 7, outputTokens: 3, think: false }, { model: "m", inputTokens: 7, outputTokens: 3, think: true }]);
    canThink = false;
    assert.equal((await ask("Analyze a database failure")).tool, "retry");
    assert.deepEqual(bodies.slice(2).map((b) => b.think), [true, false]);
  } finally {
    ollama.close();
  }
});
