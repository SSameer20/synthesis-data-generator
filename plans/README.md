# Animation plans

Based on the audit of commit 5f90de7 (`agent/task-26.md` motion rules).

| # | Plan | Severity | Status |
|---|---|---|---|
| 001 | [Motion tokens and easing](001-motion-tokens.md) | LOW | TODO |
| 002 | [Dialog enter/exit motion](002-dialog-entrance.md) | MEDIUM | TODO |
| 003 | [Dropdown menu entrance](003-menu-entrance.md) | MEDIUM | TODO |
| 004 | [Press feedback on buttons](004-press-feedback.md) | MEDIUM | TODO |

Order: 001 first (adds `--ease-out`, `--dur-fast`, `--dur-base`). After that, 002, 003 and 004 are independent of each other. All edits are in `client/app/globals.css`, so run them one at a time to avoid merge conflicts.

Deferred findings: progress bar `width`→`scaleX`, reduced-motion overrides for the chevron and the stale table, card stagger, skeleton crossfade, card hover lift.
