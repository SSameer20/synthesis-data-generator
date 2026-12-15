import type { Language } from "./api";

const ARABIC = /\p{Script=Arabic}/u;

/** Same rule as the server (`pipeline/language.ts`): Arabic when 30% of the words are, in the text or its first line. */
export function isArabic(text: string): boolean {
  const mostly = (part: string) => {
    const words = part.match(/[\p{L}\p{M}]+/gu) ?? [];
    return words.length > 0 && words.filter((w) => ARABIC.test(w)).length / words.length >= 0.3;
  };
  return mostly(text) || mostly(text.trim().split("\n")[0]);
}

/** `lang` and `dir` for an element that shows this text. */
export const textFormat = (text: string) => (isArabic(text) ? ({ lang: "ar", dir: "rtl" } as const) : ({ lang: "en", dir: "ltr" } as const));

/** Fixed texts of the chat. Data, names and logs are English in both languages. */
export const CHAT_TEXT = {
  en: {
    dir: "ltr",
    comma: ",",
    steps: { guardrail: "Checking the request", intake: "Understanding the request", research: "Designing the schema", generate: "Generating data" },
    working: "Synthesis is working. You can send when it finishes.",
    answer: "Type your answer",
    change: (project: string) => `Ask for a change to ${project}`,
    created: (name: string) => `Created ${name}.`,
    partial: "Some rows could not be generated.",
    rows: (n: number) => `${n.toLocaleString("en")} rows`,
    rowsOf: (n: number, total: number) => `${n} of ${total.toLocaleString("en")} rows`,
    activity: (steps: number, tokens: number) => `${steps} steps, ${tokens.toLocaleString("en")} tokens`,
    decide: "Decide for me",
    decideMessage: "Decide for me and use sensible defaults.",
    pickOne: "Pick an answer, or type your own below",
    pickMany: (n: number) => `Answer ${n} questions, or type your own below`,
    answered: (n: number, total: number) => `${n} of ${total} answered`,
    sending: "Sending",
    hide: "Hide questions",
    questions: "Questions from Synthesis",
  },
  ar: {
    dir: "rtl",
    comma: "،",
    steps: { guardrail: "جارٍ التحقق من الطلب", intake: "جارٍ فهم الطلب", research: "جارٍ تصميم المخطط", generate: "جارٍ توليد البيانات" },
    working: "العمل جارٍ. يمكنك الإرسال عند الانتهاء.",
    answer: "اكتب إجابتك",
    change: (project: string) => `اطلب تعديلًا على ⁨${project}⁩`,
    created: (name: string) => `تم إنشاء \`${name}\`.`,
    partial: "تعذّر توليد بعض الصفوف.",
    rows: (n: number) => `عدد الصفوف: ${n.toLocaleString("en")}`,
    rowsOf: (n: number, total: number) => `عدد الصفوف: ${n} من ${total.toLocaleString("en")}`,
    activity: (steps: number, tokens: number) => `الخطوات: ${steps}، الرموز: ${tokens.toLocaleString("en")}`,
    decide: "قرّر نيابةً عني",
    decideMessage: "قرّر نيابةً عني واستخدم إعدادات افتراضية مناسبة.",
    pickOne: "اختر إجابة، أو اكتب إجابتك أدناه",
    pickMany: (n: number) => `عدد الأسئلة: ${n}. اختر الإجابات، أو اكتبها أدناه`,
    answered: (n: number, total: number) => `تمت الإجابة عن ${n} من ${total}`,
    sending: "جارٍ الإرسال",
    hide: "إخفاء الأسئلة",
    questions: "أسئلة من Synthesis",
  },
} as const satisfies Record<Language, unknown>;
