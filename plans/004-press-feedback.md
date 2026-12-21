# 004 — Press feedback on buttons

Severity: MEDIUM · Category: Feedback · Base commit: 5f90de7 · Depends on: 001 · Status: TODO

## Problem
`.button` (~517), `.icon-button` (~249) and `.questions .option` (~860) in `client/app/globals.css` give hover feedback but nothing on press.

## Change
1. `.button`: change the transition to `background var(--dur-fast) var(--ease-out), scale var(--dur-fast) var(--ease-out)`.
2. `.icon-button`: add `transition: background var(--dur-fast) var(--ease-out), scale var(--dur-fast) var(--ease-out);`.
3. `.questions .option`: add `scale var(--dur-fast) var(--ease-out)` to its existing transition list.
4. Add:
```css
.button:active:not(:disabled),
.icon-button:active:not(:disabled),
.questions .option:active:not(:disabled) {
  scale: 0.97;
}
@media (prefers-reduced-motion: reduce) {
  .button, .icon-button, .questions .option { transition-property: background, border-color; }
}
```
- Use the `scale` property, not `transform`, so it composes with any existing `translate`.
- Keep `0.97`: a smaller value looks squishy on wide buttons.

## Do NOT touch
- Links, the tree items and menu rows (dense lists should not wobble).

## Verify
- Build passes.
- Press and hold a button: it shrinks a little, and on release it springs back in about 120ms.
- Disabled buttons do not move.
- Keyboard Enter or Space: `:active` may fire briefly. That's acceptable.
