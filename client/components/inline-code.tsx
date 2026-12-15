/** Shows text with each `word` in backticks highlighted. Code fences stay as they are. */
export function InlineCode({ text }: { text: string }) {
  // The capture group puts the highlighted parts at odd positions.
  return text.split(/(?<!`)`([^`\n]+)`(?!`)/).map((part, i) => (i % 2 ? <code className="inline-code" dir="ltr" key={i}>{part}</code> : part));
}
