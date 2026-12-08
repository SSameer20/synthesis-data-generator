import vm from "node:vm";

const context = vm.createContext({ pattern: "", value: "" });
const script = new vm.Script("new RegExp(`^(?:${pattern})$`).test(value)");

/**
 * Full-match test. Patterns are written by the LLM, so a timeout stops
 * catastrophic backtracking from freezing the server.
 */
export function matchesPattern(pattern: string, value: string): boolean {
  context.pattern = pattern;
  context.value = value;
  try {
    return script.runInContext(context, { timeout: 100 }) === true;
  } catch {
    return false;
  }
}
