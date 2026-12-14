# Task 1: decision log

## Design
- **Code owns keys, LLM owns content.** Code assigns PK/FK/uuid/unique-integer cells, so relations hold and all tables can run in parallel.
- **Plan is code, not LLM.** Splitting rows into batches is arithmetic.
- **Batch = 1000 rows (one generator), chunk = 100 rows (one LLM call).** 1000 rows in one reply risks truncation.
- **PII is redacted before any LLM call**, then an LLM checks for injection. Guardrail error = request stops.
- **Root `schema.json` = latest; `vN/schema.json` = snapshot.** Generators read the snapshot, so a later version cannot change a running one.
- **Runs are background jobs.** Large runs outlive HTTP timeouts; client polls.
- **Existing `search_web` not used.** It is a stub that returns fake results.

## Changed after live Gemini runs
- **Constraints are required-but-nullable.** When optional, the model skipped them (plan names like "Jumbo Tier").
- **Every column carries an `example` checked against its rules.** Catches double-escaped regexes that no value can match.
- **Rows are named objects, not arrays.** Arrays came back with missing cells.
- **5% spare rows per call.** Replaces invalid rows without another request.
- **Shared request pacing, and 429s wait.** Free tier is 15 requests/min; retries were burning out in a second.
- **Each chunk is saved when done.** A late failure keeps earlier rows.

## Results
- Fake LLM, 22.5k rows: exact counts, unique keys, no orphan FKs, v2 leaves v1 intact.
- Real Gemini, 120 users + 120 subscriptions + 500 payments: 3 min, exact counts, no orphan FKs. v2 and injection block also worked.
- Not run: 10k rows on real Gemini (100+ calls per table).

## Known limits
- Values are not coordinated across tables (a payment can predate its subscription).
- Junction tables can repeat a pair; composite keys are not supported.
- PII redaction misses names and street addresses.
- Run status is in memory; failed batches cannot be resumed.

## Switch to OpenAI
- **OpenAI replaces Gemini everywhere** (pipeline and `/api/model`); `@langchain/google` removed.
- **Default model `gpt-6-luna`**: low-cost tier with structured output. Change with `OPENAI_MODEL`.
- **Custom request pacing removed.** It was for Gemini's 15/min free tier; LangChain handles OpenAI rate limits.
- Live OpenAI runs work.

## Low token use (replaces row-by-row LLM generation above)
- **LLM designs, code fills.** 92% of tokens went to writing rows.
- **Research agent writes templates** such as `{first_name:lower}{seq}@example.com`; faker fills them.
- **Free text is a 50-row pool per table**, reused in larger tables. Raise `TEXT_POOL_ROWS` for more variety.
- **Ratings, prices and categories are written with the text** so they match it.
- **Removed:** 100-row chunks, spare rows, `example`, free-form row rules. `notBefore` now enforces date and number order in code.
- **Harmless schema mistakes are fixed in code**, not by another LLM call.
- Token use is logged per call.
- **Measured on `gpt-6-luna`:** small SaaS set (about 770 rows) 42k -> 2.9k tokens. Shop with 73k rows: 4.5k tokens, 3 calls, 20 s, no orphan FKs.

## Dashboard
- **Next forwards `/api/*` to the server**, so no CORS.
- **CSV is parsed and paged on the server** (50 rows), so big files stay fast in the browser.
- **File paths must match the exact layout the pipeline writes**, which blocks path traversal.
- **Plain CSS, no UI library.** Follows system light/dark mode.
- **Runs report their step** (check, design, generate) for progress display.

# Task 2: decision log

- **Project folder is created when a run starts**, so questions, failures and blocked requests are logged too.
- **Rewrite, column list and clarification share one LLM call** (intake) to save tokens.
- **Code checks the user's columns**, the prompt alone is not trusted. Names keep their case; spaces and symbols become `_`.
- **Clarification state is a file, not a LangGraph `interrupt()`.** Its in-memory checkpoint would be lost on restart.
- **Conversation is compacted only after data is created.** By then all columns are in `schema.json`, so none can be lost.
- **Names are unique ignoring case**, as macOS folders are. Rename is blocked while a project is generating.
- **Live test:** vague request led to a question and then data; 16 misspelled or odd column names all kept; v2 dropped only the column asked for.

# Task 3: decision log

- **Sidebar reference is dark, task says light only:** kept its layout and status shapes in light colours. Microphone button left out, as there is no voice input.
- **`data/conversation.json` is what the user sees; `.state.json` stays the agents' short memory.** Replaces the in-memory run list, so chats and questions survive a refresh or restart.
- **Follow-ups stay on the chat's project**, otherwise an answer to a question would start a new one. Only a new chat without @ creates a project.
- **Chat messages are stored with PII redacted**, like the logs. Attached file text is not stored with the chat.
- **Intake can just reply**, so "hi" or "thanks" does not create a version.
- **Attachments become short text** to save tokens: 5 sample rows for large data sheets.
- **Keys are saved per provider in `server/api.config.json`** and checked with a free call first. The browser only sees the last 4 characters.
- **Gemini default is `gemini-3.5-flash-lite`**; 3.1 is deprecated.
- **Live test (OpenAI):** pdf + json to 2 tables (6.6k tokens), "thanks", @ tag to v2. Gemini: only a refused key was tested.

## Diagrams in chat
- **Code draws existing schemas, the LLM only proposals and architecture.** In the first live run the LLM got types and links wrong.
- **Intake returns `wantsData`.** Without it, "show the architecture" created a new version.
- **Replies are remembered**, so "create it" works after a proposed design.
- **Intake picks one intent** (`create`, `show_schema`, `propose`, `architecture`, `chat`) and code routes on it; replaces `wantsData` and the separate diagram choice. Before, "what is schema design, I just want to understand tables" got text but no diagram.

# Task 4: decision log

- **One kind of sub-agent for all three scenarios.** A batch is project, version, table, row range and column range; the schema is read from the version folder.
- **Each generator writes its own part file; a merger joins them.** A CSV appears only when its table is complete.
- **Rows missing any column are left out and reported**, so cells never shift. If one column range fails, that table's rows are dropped.
- **Splits at more than 50 columns.** Names/emails and `notBefore` values still match across ranges.
- **Every table's first batch is started first.** Before, one large table could take all generators while they waited for the same LLM call.
- **10 generators in parallel** (was 5), to match 10 batches of 1K.
- **Known limit:** LLM-written text in different column ranges of one table is not coordinated.

# Task 5: decision log

- **Delete sits next to rename** for chats and projects, behind a confirm dialog. Both buttons share one hover strip at the row's right end.
- **Deleting a chat keeps its project and data**; deleting a project removes its folder (versions, logs, `.state.json`). Chats that used it start a new project on their next message.
- **Delete is refused (409) while a run is active**, the same rule as rename. Open pages showing deleted items go back to `/`; drafts tagged with a deleted project lose the tag.
- **New projects are named by one small LLM call** (`saas-dataset`), from the PII-redacted message. If the call fails, the name comes from the request's key words; if nothing usable is left, it stays `project-<random>`.
- **Name clashes get `-2`, `-3`**, ignoring case. The folder is created without `recursive`, so two parallel requests cannot both get the same name.
- **Input lock is shown, not only enforced:** send turns into a spinner and the placeholder says to wait. Typing a draft is still allowed. The server already refused a second message per project.
- **Intake returns `questions: [{question, options}]`** instead of one `question` string. Code keeps 1 to 4 distinct options and at most 3 questions, and asks only for `create` and `propose`; still at most 2 rounds per request.
- **Questions show as pills above the input bar.** One click per question; the last answer sends all answers as one message ("question answer" per line). Typing your own answer or "Decide for me" still works. Options are also stored as text, so memory and guardrail see the question.
- **Not tested live** in a browser or against a real model; server tests cover naming, clashes, delete and option cleanup.

# Task 7: decision log

- **Two agents, one tool loop.** The SQL agent owns the target schema (inspect, plan, apply, foreign keys); the ETL agent owns batches, queue, retries and quality checks. Code lists the tools allowed in the current state and the LLM picks only where there is a real choice (retry or move on, repair or give up). A happy-path export therefore costs no tokens; a model error falls back to the first allowed tool.
- **Types and keys from the schema, not the LLM.** FK columns take the parent key's type; keys and UNIQUE columns are `VARCHAR(255)` in MySQL so they can be indexed; `TIMESTAMPTZ`/`DATETIME`, `NUMERIC`/`DECIMAL(20,4)`, `UUID`/`CHAR(36)`.
- **Foreign keys are added after loading**, so batches load in parallel and self references (manager_id) work. A FK with rows pointing to missing parents is skipped and reported instead of failing the export.
- **The target ends up holding exactly the exported version:** missing tables created, same-column tables emptied, changed tables dropped and created. The dialog warns about this.
- **Inserts are idempotent** (`ON CONFLICT DO NOTHING` / `INSERT IGNORE`), so a retry after a lost reply never doubles rows.
- **Bad source rows are left out before loading** (repeated key, missing required value, wrong type) and reported, so one row never fails a batch of 500. Failed batches are retried smaller each round, down to single rows.
- **Quality check:** row counts, keys missing in the target, and 25 sampled rows per table compared cell by cell after normalising (decimals, time zones, booleans). Missing and different rows are loaded again, at most 2 rounds.
- **Connections:** saved on the server in `targets.config.json` (git-ignored, like API keys), shown only masked. Reusing a saved server creates a new database named after the project.
- **Supported:** PostgreSQL (tested live, including injected lost writes and failing batches) and MySQL (SQL generation unit-tested only; no MySQL server here).

## Jobs view
- **Jobs is only about ETL exports** (generation runs stay in their chats). Sidebar "Jobs" lists the latest 6 exports and links to `/jobs`: all exports with filters (running, failed or with issues), rows, batches and duration.
- **Batch detail on each export page:** every insert batch with step (load, retry, repair), row range, tries, time and error; a failed batch shows as "split for retry" with its smaller batches.
- **Export batches are saved at most every 300 ms**, since single-row retries can produce hundreds of updates.

# Task 8: decision log

- **Connections are saved under a name** (unique ignoring case, up to 40 characters). The browser gets only the name, type, the database name and which projects use it; the list shows `••••` instead of any part of the string, not even the host.
- **Export dialog, export page and jobs show "name / database"**, never the URL. Older exports that stored a masked URL show just the database.
- **Connections saved before names existed are called "Connection 1", "Connection 2"**, and can be renamed from Settings.
- **The same string cannot be saved twice**; the error names the existing connection.

## Job tags and names
- **@ lists projects, then export jobs** (with status and start time, as default names can repeat). A tagged job is a chip; up to 3 per message. Its details go into the prompt as text, like an attached file: tables with source/valid/loaded/target counts, failed or retried batches (first 10) with errors, issues and agent steps. Connection strings are never included.
- **Questions about a tagged job are chat**: intake answers from the details in up to 5 sentences and creates nothing. A message with only a tag asks "Explain how this export went."
- **Jobs have names** (default `<project> <version>`), renamed from the sidebar or the export page.

# Task 9: decision log

- **Project and version folders in the sidebar are links** to `/project/<name>` and `/project/<name>/data/<version>`; the chevron next to them still opens the file tree.
- **Project page:** table cards of the latest version (rows, columns, key, the tables it points to, description; a card opens the CSV), a Data section with every version (opens its page, export button), and the last 5 exports. The ⋯ menu has Rename, Export latest version, Data (scrolls there) and Delete; the dialogs are the sidebar's, so both stay in step, and a rename moves the page to the new address.
- **Rows are counted from the CSV files**, not taken from the schema, so a partial run shows what was really written. Counting skips line breaks inside quotes and is cached by file time.
- **Version page:** the same cards for that version, its CSV downloads, and a ⋯ menu with Export this version, Open schema and Download schema.json.

# Task 10: decision log

- **Export page in sections:** header (status, Download report, Export again), stat cards (total time, rows in target, batches, average batch time), a red "Why it failed" box when it failed, then Tables, Quality (source check, source vs target, foreign keys, issues), Timeline (each agent step with its time) and Batches.
- **Batches collapsed** behind a summary line (count, failed, retried, average time); a click opens the full batch table.
- **Back links** ("← Jobs", "← Home", "← project", "← project / version") on export, project, version and file pages.
- **Download:** the project and version pages have a Download button that asks for a format (CSV only for now) and, on the project page, a version; it downloads a zip of every table plus schema.json. Each table card has its own download icon for one CSV, no zip.
- **PDF report** from the export page and from each finished row on Jobs: summary, process timeline with each step's time and share, schema plan and tables, batch figures (wall-clock load time, sum of batch times, average, fastest, slowest, rows per second) and every batch, quality checks, issues, final status and failure reason. Built with pdfkit; zip writer has no dependency.

# Task 15: decision log

- **UI audit first**, in `agent/ui-audit.md`: what was wrong, what changed, what is open.
- **Four domains: healthcare, finance, e-commerce, SaaS.** The last two match the datasets made so far. A card fills the message box and does not send, so the request can be changed first.
- **Insights are code, not LLM**: exact, free and the same every time. Amounts have no currency sign, as the data does not say which one.
- **Local models use the OpenAI-compatible API**, not Ollama's own, so LM Studio, llama.cpp and vLLM work too. That API cannot set the context length, so Settings says how; with Ollama's small default, long requests are cut off silently.
- **A saved local key is only sent to the address it was saved for**; cloud keys never go to a local server.
- **Row limit raised from 100,000 to 5 million**, now that generating, browsing, search, downloads and exports no longer hold whole files.
- **Not tested:** a real local model (none installed here; a stand-in server was used, also in the tests), MySQL exports at this size.

# Task 16: decision log

- **Ollama's own API instead of `/v1`**: checked on Ollama 0.40.22 that `/v1` ignores `think` and the model thinks anyway. Other local servers stay on `/v1`, which has no such switch.
- **Rules decide, not a model**: asking a model first would cost the time this saves. Unclear requests get `false`.
- **Only the current request counts**: older messages, tool results and text the guardrail judges do not turn thinking on.

# Feedback 1: decision log

- **Missing schema diagram:** the model had picked the right action, but the diagram was drawn only for projects with generated data and silently dropped otherwise. Attached SQL is now drawn by code, so it is exact. Not caused by task 16.
- **Diagram requests do not depend on the model alone:** plain wording such as "give schema design" wins over a wrong intent. Requests made only of such everyday words also skip the model's safety check, which bonsai-2 sometimes failed.
- **Chat history was passed before**, but in full and shortened only after data was created. It is now compacted after 3 requests, then every 2, after the reply is sent.
- **History goes to the agent that understands the request.** The safety check sees only the last reply, and the schema designer gets the rewritten request plus the kept schema, to keep prompts short.
- **Names survive compaction by code, not by the model:** projects, versions, tables, export jobs and files go into a numbered log in order, next to the model's summary. Small models drop or misspell names.
- **Moving to another project in one chat** (@ tag) used to lose what came before, as memory is per project. The chat now passes it along.
- **Safety check and summary never think** (Ollama): words such as "why a job failed" in an earlier reply turned it on, which cost up to 3 minutes per message.

# Feedback 2: decision log

- **Scrollbars:** project, version and export pages scrolled inside their centred column, which put the bar mid-page. The whole content area scrolls now, with no visible bar; the same for lists and other pages. Wide tables keep theirs, as it is the only sign of more columns.
- **Start cards** follow `assets/card-design.png`. Colors are deeper than in the reference, so white text stays readable (contrast at least 4.5:1). The sample sheets are illustrations; the numbers on the badges come from each card's first template.
- **Start page text:** "Generate realistic test data". The purple background glow is gone, so the cards carry the color.
