# 003 — Dropdown menu entrance

Severity: MEDIUM · Category: Feedback & origin · Base commit: 5f90de7 · Depends on: 001 · Status: TODO

## Problem
`.menu-list` (`client/app/globals.css` ~2114) mounts with `{open && ...}` in `client/components/menu-button.tsx:35` and `download-menu.tsx:51`. It pops in with no motion and has no origin. The panel sits at `top: calc(100% + 4px); inset-inline-end: 0`, so it grows from the top corner at the inline end.

## Change (CSS only)
Add to `.menu-list`:
```css
  transform-origin: top right;
  animation: menu-in 150ms var(--ease-out);
```
Then add:
```css
.menu-list:dir(rtl) { transform-origin: top left; }
@keyframes menu-in {
  from { opacity: 0; scale: 0.97; }
}
@media (prefers-reduced-motion: reduce) {
  .menu-list { animation: none; }
}
```
- No exit animation: the menu unmounts, and an instant close is right for frequent use.
- Never animate from `scale: 0`.

## Do NOT touch
- The TSX files. Do not add a library.

## Verify
- Build passes.
- Open the project menu and the download menu. The panel should grow out of the trigger corner in about 150ms. Open and close it quickly many times: it must never feel laggy.
- Switch to Arabic: the panel grows from the top-left.
