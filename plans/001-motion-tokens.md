# 001 — Motion tokens and easing

Severity: LOW (do first: 002–004 depend on it) · Category: Cohesion & tokens · Base commit: 5f90de7 · Status: TODO

## Problem
`client/app/globals.css` has no motion tokens. Durations are hard-coded (0.12s, 0.15s, 0.18s) and most transitions set no easing, so they get the browser default `ease`.

## Change
1. In the first `:root` block (top of `client/app/globals.css`, after `--shadow-menu` at about line 51), add:
```css
  --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
  --ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);
  --dur-fast: 120ms;
  --dur-base: 200ms;
```
2. Replace each hard-coded UI transition duration with a token and add the easing:
   - `0.12s` → `var(--dur-fast) var(--ease-out)` (`.button` ~531, `.domain-card` ~656, `.questions .option` ~870, `.table-card` ~2008, `.back-link` ~2153, `.card-download` ~2246, `.figure-card` ~2809, and `.questions .option` border transition at ~2809 if present).
   - `.tree-toggle .chevron` `rotate 0.15s` → `rotate var(--dur-fast) var(--ease-out)`.
   - `.questions` `animation: rise 0.18s ease-out` → `rise var(--dur-base) var(--ease-out)`. Do the same for the veil (`fade 0.18s ease-out`).
   - In multi-value transitions, put the duration and easing on every value. Example: `border-color var(--dur-fast) var(--ease-out), background var(--dur-fast) var(--ease-out)`.

## Do NOT touch
- `.spinner` (linear infinite is correct), `.skeleton` pulse, `.progress span`, or `.table-wrap.stale` (its 150ms delay is deliberate).
- Any colour, size or layout.
- No other file.

## Verify
- `grep -nE 'transition|animation:' client/app/globals.css`: no bare `0.12s` or `0.18s` left in the places listed above.
- `cd client && npm run build` passes.
- Feel check: hover buttons and cards. They should feel the same or slightly snappier, never slower.
