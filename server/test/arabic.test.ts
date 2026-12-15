import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { AskLlm } from "../src/pipeline/llm.js";

// storage.ts reads DATA_DIR on import, so set it before loading the pipeline.
const dir = await mkdtemp(path.join(tmpdir(), "arabic-"));
process.env.DATA_DIR = dir;
process.env.API_CONFIG = path.join(dir, ".api.config.json");
const { detectLanguage, missingTerms, normalizeArabic, pickedInEnglish, translateToArabic } = await import("../src/pipeline/language.js");
const { redactPii } = await import("../src/pipeline/guardrail.js");
const chats = await import("../src/conversations.js");
after(() => rm(dir, { recursive: true }));

test("language: Arabic with English names is Arabic, English with Arabic values is English", () => {
  assert.equal(detectLanguage("أنشئ جدول users فيه id و name"), "ar");
  assert.equal(detectLanguage("أنشئ هذه الجداول:\nCREATE TABLE users (id INT PRIMARY KEY, name TEXT, email TEXT, city TEXT, created_at DATE);"), "ar");
  assert.equal(detectLanguage("create a users table with names such as محمد"), "en");
  assert.equal(detectLanguage("500"), null);
});

test("normalizer: marks, stretching, digits and punctuation, but no letter that carries meaning", () => {
  assert.equal(normalizeArabic("أُرِيـــدُ ١٬٥٠٠ صفّ، شكراااا؟‏"), "أريد 1,500 صف, شكرا?");
  assert.equal(normalizeArabic("على مدرسة"), "على مدرسة");
});

test("personal data in Arabic digits is redacted; other text stays as typed", () => {
  assert.equal(redactPii("رقمي ٥٥٥-١٢٣-٤٥٦٧"), "رقمي [REDACTED_PHONE]");
  assert.equal(redactPii("أريد ٥٠٠ صف"), "أريد ٥٠٠ صف");
});

test("translations must keep names and numbers", async () => {
  assert.deepEqual(missingTerms("`orders` has 1,500 rows in order_items, v2", "`orders` فيه 1500 صف في order_items، v2"), []);
  assert.deepEqual(missingTerms("1,500 rows in order_items", "صفوف"), ["1500", "order_items"]);
  let calls = 0;
  const ask: AskLlm = async (schema) => schema.parse({ texts: calls++ ? ["ما زال خطأ"] : ["تم", "خطأ"] });
  const result = await translateToArabic(ask, () => {}, ["Done", "", "120 rows"]);
  assert.deepEqual([result, calls], [["تم", "", "120 rows"], 2]); // a wrong number is never shown
});

test("picked answers map back to their English originals", () => {
  const shown = [{ question: "كم؟", options: ["قليل", "كثير"] }, { question: "أين؟", options: ["هنا"] }];
  const english = [{ question: "How many?", options: ["few", "many"] }, { question: "Where?", options: ["here"] }];
  assert.equal(pickedInEnglish("كم؟ كثير\nأين؟ هنا", shown, english), "How many? many\nWhere? here");
  assert.equal(pickedInEnglish("قليل", shown.slice(0, 1), english), "few");
  assert.equal(pickedInEnglish("شيء آخر", shown, english), null);
});

/** Translates with fixed texts; everything else answers like a pipeline model. */
function fakeLlm(intake: Record<string, unknown>, options: { translatorDown?: boolean } = {}) {
  const inputs: { system: string; user: string }[] = [];
  const ask: AskLlm = async (schema, system, user) => {
    inputs.push({ system, user });
    if (options.translatorDown && system.startsWith("You translate")) throw new Error("down");
    if (system.startsWith("You translate Arabic")) return schema.parse({ english: "I want customer data" });
    if (system.startsWith("You translate the replies")) return schema.parse({ texts: JSON.parse(user).texts.map((t: string) => `عربي ${t}`) });
    if (system.startsWith("Name the folder")) return schema.parse({ name: "customers-dataset" });
    if (system.startsWith("You prepare")) return schema.parse({ intent: "chat", request: "", questions: [], reply: null, showDiagram: false, diagramKind: null, mermaid: null, tables: [], removed: [], query: null, ...intake });
    if (system.startsWith("Summarize")) return schema.parse({ summary: "s" });
    return schema.parse({ allowed: true, reason: "ok" });
  };
  return { ask, inputs, translations: () => inputs.filter((i) => i.system.startsWith("You translate")).length };
}

async function chat(text: string, ask: AskLlm, existing?: Parameters<typeof chats.sendMessage>[1]) {
  const conversation = await chats.sendMessage({ text, attachments: [] }, existing, ask);
  while (chats.isRunning(conversation)) await new Promise((resolve) => setTimeout(resolve, 5));
  const [user, reply] = conversation.messages.slice(-2) as any[];
  return { conversation, user, reply };
}

test("Arabic chat: every version of the text is kept, the pipeline sees English, the reply is Arabic", async () => {
  const questions = [{ question: "How many rows?", options: ["100", "Many"] }];
  const first = fakeLlm({ intent: "create", questions });
  const { conversation, user, reply } = await chat("أُريد بيانات العملاء", first.ask);
  assert.deepEqual([user.language, user.text, user.normalizedText, user.englishText], ["ar", "أُريد بيانات العملاء", "أريد بيانات العملاء", "I want customer data"]);
  assert.equal(conversation.project, "customers-dataset");
  assert.ok(first.inputs.filter((i) => !i.system.startsWith("You translate")).every((i) => !/[؀-ۿ]/.test(i.user)));
  assert.deepEqual([reply.status, reply.language, reply.text, reply.englishText], ["needs_input", "ar", "عربي How many rows?", "How many rows?"]);
  assert.deepEqual(reply.questions, [{ question: "عربي How many rows?", options: ["عربي 100", "عربي Many"] }]);
  assert.deepEqual(reply.englishQuestions, questions);
  assert.ok(reply.activity.some((a: any) => a.tool === "normalize_arabic"));

  // A picked answer needs no translation, only the reply does.
  const second = fakeLlm({ reply: "Fine." });
  const picked = await chat("عربي Many", second.ask, conversation);
  assert.deepEqual([picked.user.englishText, picked.reply.text, second.translations()], ["Many", "عربي Fine.", 1]);

  // Digits alone stay in the language of the chat; an English message switches back.
  assert.equal((await chat("٥٠٠", fakeLlm({ reply: "Ok." }).ask, conversation)).user.englishText, "500");
  const english = fakeLlm({ reply: "You're welcome." });
  const back = await chat("thank you very much", english.ask, conversation);
  assert.deepEqual([back.user.language, back.user.englishText, back.reply.text, english.translations()], ["en", undefined, "You're welcome.", 0]);
  assert.doesNotMatch(await readFile(path.join(dir, conversation.project, ".state.json"), "utf8"), /[؀-ۿ]/);
});

test("without a translator the chat still works", async () => {
  const { user, reply } = await chat("أريد بيانات", fakeLlm({ reply: "Here." }, { translatorDown: true }).ask);
  assert.deepEqual([user.englishText, reply.status, reply.text], [undefined, "replied", "Here."]);
});
