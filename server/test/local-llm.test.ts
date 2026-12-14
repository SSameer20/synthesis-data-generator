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

/** A stand-in for Ollama: answers with the queued replies and records the requests. */
const requests: { body: any; authorization?: string }[] = [];
const replies: (string | number)[] = [];
const server = createServer(async (req, res) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  res.setHeader("content-type", "application/json");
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
