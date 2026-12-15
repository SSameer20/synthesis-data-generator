# UI/UX audit (task 15)

Checked every page at 1440x900 and 390x844 in Chromium, against a copy of the real data.

## Fixed

| Page | Fault | Change |
| --- | --- | --- |
| Start | Generic example cards, three prompts in total | Four domain cards (healthcare, finance, e-commerce, SaaS) with three ready requests each; own schema is its own button |
| Start | Without a key or model, the first message simply failed | A notice with a link to Settings |
| Project, version | Only row and column counts, nothing about the data | Domain insights: key figures, category breakdowns, size, share of filled cells |
| Project, version | Plain "Loading…", then the page jumps | Placeholders in the final layout |
| Version, files | The same path shown two or three times | Back link and title only |
| Project | Status written "done" here and "Done" in Jobs; "1 versions" | Same labels; singular |
| Table | Pager cut off at the bottom of the window | Only the table scrolls; the pager is always visible |
| Table | Only Previous and Next: page 20,000 was out of reach | First, Last and a page number to type |
| Table | No sign that a search is running | Spinner, and old rows fade |
| Table | Missing file: "Loading" forever, with search and download for nothing | Only the error |
| Jobs | Row lines broken and target names cut to "bank_user_…" | Cell layout fixed, wider page |
| Jobs | "0 / 0" rows for exports that failed before loading | "–" |
| Jobs, phone | Table ran out of the page | Table scrolls on its own |
| Jobs | A filter without matches said there are no exports | Own text for an empty filter |
| Sidebar | A long chat list pushed Data and Jobs out of view | Six latest chats plus the open one, "Show all" for the rest |
| Log | The whole log was sent to the browser; one damaged line hid all of it | Pages of entries from the server, newest first; a damaged line is marked |
| Sidebar | No way to find a project in a long data tree | A filter from 11 projects on |
| All | Every browser tab had the same title | Page, project or file name in the title |
| All | No way past the sidebar with the keyboard | "Skip to content" link |

## Open

- Light theme only, as decided in task 3.
- Not tested with a screen reader.
