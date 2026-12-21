# 002 — Dialog enter/exit motion

Severity: MEDIUM · Category: Spatial continuity · Base commit: 5f90de7 · Depends on: 001 · Status: TODO

## Problem
The native `<dialog>`s opened with `showModal()` (`client/components/confirm-dialog.tsx`, `rename-dialog.tsx`, `export-dialog.tsx`) appear and disappear instantly. Current CSS, `client/app/globals.css` ~1534:
```css
dialog { ... box-shadow: var(--shadow-modal); }
dialog::backdrop { background: rgb(44 51 63 / 0.45); }
```

## Change (CSS only)
Append inside the existing rules:
```css
dialog {
  /* existing props stay */
  opacity: 0;
  scale: 0.96;
  transition:
    opacity var(--dur-base) var(--ease-out),
    scale var(--dur-base) var(--ease-out),
    overlay var(--dur-base) allow-discrete,
    display var(--dur-base) allow-discrete;
}
dialog[open] {
  opacity: 1;
  scale: 1;
}
@starting-style {
  dialog[open] { opacity: 0; scale: 0.96; }
}
dialog::backdrop {
  /* existing background stays */
  opacity: 0;
  transition:
    opacity var(--dur-base) var(--ease-out),
    overlay var(--dur-base) allow-discrete,
    display var(--dur-base) allow-discrete;
}
dialog[open]::backdrop { opacity: 1; }
@starting-style {
  dialog[open]::backdrop { opacity: 0; }
}
@media (prefers-reduced-motion: reduce) {
  dialog, dialog::backdrop { transition-duration: 0s; }
}
```
- The transform origin stays at the default center. That is correct for modals.
- Use the `scale` property, never `transform`, so nothing that sets `transform` on a dialog is overridden.
- Never use `scale: 0`.

## Do NOT touch
- The dialog TSX files and the open/close logic.
- `.export-dialog` sizing.

## Verify
- Build passes.
- Open and close the delete confirm, rename and export dialogs. Each should fade and scale in over about 200ms and out again, with the backdrop fading. Esc and the buttons must still close it right away.
- In DevTools, open the Animations panel at 10% speed: no jump at the start or end.
- Safari or Firefox without `allow-discrete` support: the exit snaps, which is fine; the entrance still animates.
- With reduced motion emulated: the dialog appears instantly.
