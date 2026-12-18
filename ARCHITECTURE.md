- Scaffefold simple node + ts backend and simple next js client

## Dataset pipeline (`server/src/pipeline/`, LangGraph)

```
message -> guardrail -> intake -> (question or reply to user) or research -> plan -> generator x N (10 in parallel) -> merger -> CSV files
```

| Step | File | Does |
| --- | --- | --- |
| guardrail | `guardrail.ts` | Redacts PII (email, card, IP, SSN, phone), then LLM blocks prompt injection only, and only for messages with a suspicious word (`needsGuardrail`). Off-topic, vague or "delete this column" messages pass; intake answers them and says what the app can do (`ABILITIES`) |
| intake | `intake.ts` | One LLM call: rewrites the request (typos, vague words), lists columns the user gave, asks a question if it cannot proceed, or just replies ("thanks") |
| research | `research.ts`, `schema.ts` | LLM writes tables, keys, constraints, string templates, row counts; code repairs mistakes with one sensible fix (`normalizeDataset`, such as a unique foreign key with more rows than its parent), validates and sends the rest back |
| plan | `orchestrator.ts` | Creates the version folder, splits tables into batches of 1000 rows and 50 columns (up to 20,000 rows in large tables, so there are never thousands of batches). Ranges never overlap; the first batch of every table goes first |
| generator | `generator.ts` | Reads the version schema, fills its rows and columns in code, saves them as a part in `vN/.parts/`. One LLM call per table (per 50 columns) that has free text |
| merger | `merger.ts` | Checks the parts and joins them into one CSV per table, in row and column order. Rows missing any column are left out and reported. Deletes the parts |

- Tokens do not grow with rows: code fills keys, numbers, dates, categories and templated strings (`template.ts`, faker).
- The LLM writes free text once per table (per 50 columns in wider tables): `TEXT_POOL_ROWS` (default 50) rows, reused in larger tables. Tables up to 20 rows with categories or numbers are LLM-written too.
- `llm.ts` calls the provider chosen in Settings (`settings.ts`, `agent/model.ts`): OpenAI (`OPENAI_MODEL`, default `gpt-6-luna`) or Gemini (`GEMINI_MODEL`, default `gemini-3.5-flash-lite`). A key saved in `server/api.config.json` (git-ignored) wins over `.env`; read on every call.
- Local models (`askLocal` in `llm.ts`): any server with an OpenAI-compatible API (Ollama, LM Studio, llama.cpp, vLLM). It does all the thinking the hosted models do: guardrail, intake, schema design, tool choice in exports. The JSON schema goes into the prompt and, where supported, into `response_format`; replies are checked with zod and mistakes sent back (3 tries).
- Ollama (`agent/ollama.ts`, recognized by `/api/version`) is called through its own `/api/chat`, as its `/v1` API ignores `think`. `needsThinking` picks `think: true` or `false` for every request from its text, without a model call: true only for root causes, failure analysis, query optimization and the like. Logged as `think` with each LLM call. A model that cannot think is asked again with `false`.
- Speed with local models: replies leave out null, false and empty fields, which code puts back (`shortSchema`, `fillReply`); design mistakes are repaired by code (`repair.ts`) instead of asked again (hosted models get one try first); 15 instead of 50 free-text rows per table; folder names come from code; no memory summaries during a guided chat.
- Limit: 5,000,000 rows per run (`MAX_ROWS`).
- `required.ts`: a schema that drops a user's column, or an existing column not asked to be removed, is sent back. Only optional columns (and foreign keys) may be empty.
- `conversation.ts`: agent memory per project. The answer to a question is the next message, so it survives restarts. At most 2 questions in a row. Every request carries a summary of older messages plus the latest ones. After 3 finished requests, then every 2 (or over 6000 characters), older messages are folded into the summary (at most 150 words) in the background; the next request waits for it, up to 60 s. `timeline` (`timeline.ts`) is a numbered log written by code: each request, its outcome and the exact project, version, table, export job and file names, oldest first. The model never rewrites it; the latest 20 requests are listed in full, older ones by name. When a chat moves to another project, the last 10 requests from its other projects are passed along too. `design` keeps an attached or proposed schema word for word until it is created.
- `sql-query.ts`: intent `sql` ("write a sql query to get the top record"): one LLM call writes the query from the tagged or latest schema (or an attached or proposed one). Code checks that its tables exist and reserved names are quoted, and asks once more if not. It is written for the database the user names, else the one a pasted script is made for, else the project's export target (`databaseFor`; T-SQL for SQL Server), else PostgreSQL. The query is never run; the chat shows it in a code block with a copy button. Code also decides when the wording plainly means SQL, and asks "SQL query or actual rows?" when "query" could mean either.
- `records.ts`: intent `query` ("give me 2 random records", "5 users from Austin"): intake only fills `{ tables, limit, random, filters, version }`; code reads the rows from the version's CSV files (latest by default, at most 50 per table, filters equals/contains/greater_than/less_than) and the chat shows them as tables. No version is created, and the answered request is closed.
- `sql-tables.ts`: reads CREATE TABLE (and ALTER TABLE keys) from a message, so an attached .sql file can be drawn before any data exists. `keepSchemaOnly` runs before the guardrail: a pasted script keeps its tables and the user's words, while CREATE DATABASE, USE, GO, SET and comments between statements are dropped. A message with only tables and everyday words ("use this and create 100 records") skips the guardrail model, which sometimes blocked it (`isPlainSchemaRequest`).
- `guide.ts`: guided chat, see below.
- `diagram.ts`: draws tables as Mermaid code from the schema, the attached SQL or an earlier proposal. SQL-like Mermaid from a model is repaired; an unusable block diagram is replaced by one drawn by code. A message that plainly asks for a schema or diagram always gets one when tables are known, whatever intent the model picks (`asksForDiagram`). Proposed schemas and architecture diagrams are Mermaid code from intake. The chat renders them with `mermaid`.
- `log.ts`: every LLM call (model, tokens, instructions, input, output) and tool call (`data.tool`, `data.params`). Redacted text only. `log-pages.ts` serves a log in pages, newest first; its line index grows with the file.

### Guided chat (domain cards)

```
card -> own schema? yes: attach or paste / no: create one? -> first message with `guided: true`
  -> schema + diagram, "OK?" -> 5 sample rows per table, "OK?" -> "how many rows?" -> data -> "insert into a database?"
```

- Typing "create a schema for a hospital" starts the same review without a card, also with a row count or a file in the message (`asksForNewSchema`). No rows are made before the diagram is approved.
- A new schema and plain changes ("add a phone column", `isPlainEdit`) skip intake: one LLM call each. A change returns only the tables it touches; `applyChange` merges them.
- The questions before the first message are in `new-chat.tsx`, so browsing cards creates no project. The rest is `guide` in `.state.json`: `{ stage: schema | sample | rows, draft }`, where `draft` is the schema under review.
- Plain answers ("yes", "no", "about 10k") are read by code, without a model call. Anything else goes through guardrail, intake and research with the draft as the current schema: a changed design is shown again, changed values make a new sample, counts per table start the run. Other questions are answered and the open one is asked again.
- A single number is for the largest table; the others follow in proportion, and tables of up to 20 rows do not grow (`scaleRows`).
- Sample rows are made by the normal generators in the hidden folder `.sample`, then deleted. Only the final run creates a version.
- The database question follows every successful run, not only guided ones. "Yes" opens the export dialog; "No" is remembered in the browser.

Outside the pipeline:
- `conversations.ts`: chats shown in the dashboard, saved in `data/conversation.json` with messages, times and tool activity. A new chat creates a project; follow-ups stay on it; an @ tag switches project.
- `attachments.ts`: turns json, csv, xlsx, txt and pdf files into text (max 20,000 characters). Large sample sheets send 5 rows; sheets that list columns are sent whole.

```
data/                  (git-ignored, override with DATA_DIR)
  conversation.json    all chats
  project-ab12cd34/
    schema.json        latest schema
    logs.jsonl         every agent step and LLM call
    .state.json        agent memory (hidden in the dashboard)
    v1/
      schema.json      schema used for v1
      user.csv
      subscription.csv
```

## Arabic chat (`pipeline/language.ts`, called from `conversations.ts`)

```
Arabic message -> redact PII -> normalize (code) -> translate to English (LLM) -> pipeline, memory and logs in English
               -> reply translated to Arabic (LLM); names, data, SQL and diagrams stay English
English message -> pipeline as before (intake rewrites it), no extra LLM call
```

- Language is decided per message: Arabic when 30% of the words are, in the message or its first line. Digits alone, or one English word answering a question, keep the chat's language.
- `normalizeArabic`: removes vowel marks, stretching and invisible characters; plain digits and punctuation. Letters that can change a word (أ, ة, ى) stay.
- Stored in `conversation.json`: a user message has `text` (as typed, PII redacted), `normalizedText` and `englishText`; a reply has `text`, `englishText`, and `questions` with `englishQuestions`. A picked answer is mapped back to its English original without the LLM.
- `missingTerms` checks that snake_case names, backticked words, versions and numbers of 2 or more digits survive a translation. One retry; then that reply text stays English. If the model cannot be asked, the Arabic text goes to the pipeline as it is and `englishText` is missing.
- Client (`lib/language.ts`): the page language decides the sides and labels of a chat; each message and the message box only set their own reading direction, so an Arabic reply on an English page still starts next to its icon. Tables of data, diagrams and logs are always left to right. The dashboard language is a separate setting (see Dashboard).

## Reading large files (`pipeline/csv.ts`)

Nothing loads a whole CSV into memory.

- `getCsvIndex`: one pass finds the row count and the byte position of every 64th row (quotes respected). Cached until the file changes.
- `readRows`, `readRowsAt`: any page or row number, by reading only its part of the file.
- Search and filters: one pass in 1 MB pieces. Row numbers of the last 4 searches are kept, so further pages are instant. A cancelled request stops the pass.
- `FileRows`: rows by number for the ETL export, read in windows of 1024. `sampleRows`: 10,000 spread rows for storage estimates.
- Zip downloads (`src/zip.ts`) are streamed, up to 4 GB.

Measured on 2.2 million rows (205 MB), before -> after: first page 1.0 s -> 0.24 s, then 2 ms; last page 1.3 s -> 2 ms; a search stays at 1.5 s, its further pages take 1 ms. Generating takes 6 s without the LLM, a Postgres export 17 s; each peaks at about 1 GB of memory.

## Insights (`server/src/insights.ts`)

Finds the domain (healthcare, finance, e-commerce, SaaS, else general) from words in table and column names, then works out up to 4 figures and 3 breakdowns that fit it, plus size and share of filled cells. Code only, no LLM; one pass per file, cached until a file changes. A new domain is an entry in `DOMAINS` there and in `client/lib/domains.ts`.

## Capacity check (`server/src/capacity/`)

```
chat question about space -> capacity agent: LLM picks target database, row count, insert or not
  -> provider from the connection string (code) -> LLM picks optional tools; required tools always run
  -> fixed-SQL tools fill metrics -> estimate from CSV values (scaled) or schema -> decide (code)
  -> facts go to intake as context -> reply; "insert" starts an export when not rejected
```

The LLM only understands, plans and picks tools. Every query, the provider, the estimate and the decision are code.

| File | Does |
| --- | --- |
| `types.ts` | `Provider` (scheme, size model, tools, connect), `CapacityTool` (fixed SQL into `Metrics`), `CapacityCheck` |
| `engine.ts` | `estimateTable` from real values (row overhead, PK/UNIQUE/FK indexes per product, x1.25 fill) or `estimateFromSchema`; `runTools` (a failing tool becomes a note); `decide`: available = smallest limit + space of replaced tables; reject if required > available, warn if > 80% or no limit could be read, else safe |
| `providers/postgres.ts` | `database_size`, `table_sizes`, `disk_free` (`df` through `COPY FROM PROGRAM`; superuser or `pg_execute_server_program` + `pg_read_all_settings`), optional `tablespaces`, `server_size` |
| `providers/sqlserver.ts` | `database_files` (size, SpaceUsed, max size; capped growth is a limit), `volume_free` (`sys.dm_os_volume_stats`, needs VIEW SERVER STATE, plus free space inside files), `edition_limit` (Azure MaxSizeInBytes, Express 10 GB), `table_sizes`, optional `log_space`. `sqlserver://user:pass@host:1433/db?trustServerCertificate=true` (`mssql` driver) |
| `providers/oracle.ts` | `schema_size`, `default_tablespace`, `user_quota` (`user_ts_quotas`, UNLIMITED TABLESPACE), `tablespace_free` (`dba_free_space` + autoextend room in `dba_data_files`, else `user_free_space`), `table_sizes`. `oracle://user:pass@host:1521/SERVICE` (`oracledb` thin mode) |
| `providers/mysql.ts` | `database_size`, `table_sizes`, `tablespace_limit` (capped `innodb_data_file_path`); free disk is not readable over SQL, so usually a warning |
| `agent.ts` | The chat capacity agent above. Targets: the project's export target, then saved connections |

Oracle connections can be saved and checked; loading into Oracle is not supported yet. Adding a product = one provider file in `PROVIDERS`.

## ETL export (`server/src/etl/`)

```
export button -> ETL agent (tool loop) -> SQL agent: inspect_target -> plan_schema -> check_capacity -> apply_schema
              -> check_source -> queue_batches -> run_queue (4 workers) -> [retry_failed] -> quality_check
              -> [load_missing -> quality_check] -> SQL agent: add_relationships -> finish
```

| File | Does |
| --- | --- |
| `targets.ts` | Saved connection strings (`server/targets.config.json`, git-ignored, passwords never sent to the browser) and each project's target database. SQL Server strings may also be ADO.NET (`Server=...;Database=...`) or JDBC; `toUrl` turns them into `sqlserver://`. Paste a string (use its database, or create one named after the project), or reuse a saved server: a new database named after the project (`SaaS-dataset` -> `saas_dataset`) |
| `database.ts` | One `Db` interface over `pg`, `mysql2` and `mssql` (parameters `@p1`, `@p2`). Dates come back as text |
| `dialect.ts` | Type mapping (FK columns take the parent key's type; MySQL keys get `VARCHAR(255)`), `CREATE TABLE` with PK, NOT NULL, UNIQUE; FK statements; idempotent multi-row inserts (`ON CONFLICT DO NOTHING` / `INSERT IGNORE` / on SQL Server 2016+ one JSON parameter read with `OPENJSON` and `NOT EXISTS`, as it allows only 2,100 parameters); nullable unique columns get a filtered index on SQL Server; value normalising for comparisons |
| `sql-agent.ts` | Inspect: tables, columns, row counts. Plan per table: `create` (missing), `keep` (same columns, empty), `empty` (same columns, has rows), `recreate` (other columns). Apply drops old FKs first. FKs are added after loading (so self references and load order do not matter); a FK with orphan rows is skipped and reported |
| `capacity.ts` | SQL agent tool `check_capacity`, before any change to the target: runs the target product's capacity tools from `src/capacity/` and stops the export when the decision is reject. Nothing is inserted then |
| `introspect.ts` | Schema reference: reads a saved connection's database from the catalog (tables, columns with DDL types, NOT NULL, PK, UNIQUE, CHECK, FKs, enum values as CHECK, comments, estimated row counts; never rows) and writes it as CREATE TABLE statements, attached to a chat message as `<db>-schema.sql`. Intake replicates it. The database is saved as a schema source: an export never targets it (a project named like it gets `<name>_test_data`) |
| `source.ts` | Reads the version's CSVs in schema column order. `check_source` leaves out rows the target would refuse (repeated key, missing required value, wrong type), so one bad row never fails a batch; counts FK orphans |
| `queue.ts` | Worker queue with tries and growing pauses. A failed job never stops the others |
| `etl-agent.ts` | The tool loop. Code lists the tools allowed in the current state; the LLM picks when there is a choice (retry vs check, repair vs give up) and code runs the tool. `retry_failed` splits batches smaller each round, down to single rows. `quality_check` compares counts, keys missing in the target and a sample of values cell by cell; `load_missing` inserts missing rows and replaces different ones (at most 2 rounds) |
| `exports.ts` | Export jobs (`data/exports.json`), progress per table, activity; every tool and LLM call goes to the project's `logs.jsonl` |

- Each export first creates the target database again if it was dropped (`ensure_database`), then inspects it.
- Project export loads the latest version folder; a version export loads that folder. The target ends up holding exactly that version.
- One export per project at a time; a project that is generating or exporting cannot be renamed, deleted or exported.

## API

- `POST /api/conversations` `{ text, project?, attachments?, guided? }`: new chat; `guided` confirms schema, sample and row count in turn (replies carry `guide`). `POST /api/conversations/:id/messages`: next message, also to answer a question.
- `PATCH /api/conversations/:id` `{ title }`: rename a chat (1 to 60 characters).
- `GET /api/conversations`, `GET /api/conversations/:id`: poll until the last message is not `running`. Other states: `needs_input`, `replied`, `done`, `partial` (some batches failed, FKs may point to missing rows), `rejected`, `failed`.
- `POST /api/attachments?name=`: file as body (max 5 MB), returns its text to send with a message.
- `GET`, `PUT /api/settings`: provider and key, or for `local` `{ baseUrl, model, apiKey? }`, saved only when the server answers and has the model. Keys are never returned. `POST /api/settings/local-models` `{ baseUrl, apiKey? }`: models on a local server.
- `PATCH /api/projects/:name` `{ "name": "..." }`: rename. 409 if the name is taken or the project is busy.
- `POST /api/connections` `{ name, dialect, url }`: save a server from Settings under a unique name, after a test connection (the type must match the URL). `PATCH /api/connections/:id` `{ name }`: rename. `GET /api/connections/:id/databases`: databases on the server. `GET /api/connections/:id/schema?database=`: the database's schema as a .sql attachment `{ name, size, text, truncated, tables }`; marks it a schema source. The browser only ever gets names, types and database names, never the connection string. `DELETE /api/connections/:id`: only when no project uses it.
- `GET /api/projects/:name/capacity?version=`: capacity check of the project's target without loading (decision, limits, tools, per table). A chat message about capacity, storage or space runs the capacity agent; its facts are context for the reply. Export jobs carry `capacity`.
- `GET /api/targets`: saved connections and project targets, without passwords. `PUT /api/projects/:name/target` `{ name, url, createDatabase }` or `{ connectionId }`: test, create the database if asked, save. `DELETE` to remove.
- `POST /api/projects/:name/exports` `{ version? }`: start the ETL agent (latest version without one). `GET /api/exports/:id`: poll until not `running` (`done`, `partial`, `failed`). `GET /api/projects/:name/exports`: history.
- `PATCH /api/exports/:id` `{ name }`: rename an export job (default `<project> <version>`).
- Tags in the chat box (typing @): `@<project>` tags a project; `@<project>-` lists its versions and export jobs, and `@<project>-v2` sends `version: "v2"` (records are read from it, and intake is told). `@db:` lists saved connections, `@db:<connection>/` their databases; picking one attaches its schema (`GET /api/connections/:id/schema`) as a .sql file to replicate.
- Messages take `jobs: [id]` (at most 3): export jobs tagged with @. Their details (tables, counts, failed or retried batches, issues, agent steps; never connection strings) are added to the prompt like attached files, and intake answers questions about them as chat. A new chat with only a job tag stays on that job's project.
- `GET /api/jobs`: every ETL export, newest first, with row and batch counts. Details, including every insert batch with tries, retries (split batches) and errors, are in `GET /api/exports/:id`.
- `GET /api/projects/:name`: project page data: latest tables (rows counted from the CSVs, cached by file time), versions newest first, target, last 5 exports. `GET /api/projects/:name/versions/:version`: one version's tables. `GET …/versions/:version/insights`: its domain and key figures.
- `GET /api/projects/:name/download?version=&format=csv`: every table CSV plus schema.json of one version as a zip (`src/zip.ts`, no dependency). `GET /api/files/raw?download=1` saves one file.
- `GET /api/exports/:id/report`: PDF report of an export (`src/etl/report.ts`, pdfkit): summary, timeline with time per step, tables, batch stats and every batch, quality checks, issues, final status, failure reason.
- `GET /api/files`: data folder as a tree.
- `GET /api/files/table?path=&page=&search=`: 50 parsed CSV rows.
- `GET /api/files/raw?path=`: the file itself.

## Dashboard (`client/`)

`/` new chat with domain cards (`/new` redirects to it), `/<conversation-id>` chat, `/files/<path>` CSV, schema or log view, `/project/<name>` project tables, versions and exports (⋯ menu: rename, export, data, delete), `/project/<name>/data/<version>` one version, `/jobs` all exports, `/exports/<id>` an export with its batches, `/settings`. Export buttons on project rows (latest version) and version folders open the target dialog. Sidebar: chats with status marks, recent exports (Jobs), data folder tree. Light theme only. No auth; demo only.

Key names are highlighted in chat texts and export results (`components/inline-code.tsx`): words in backticks (intake writes names that way), names the page knows (its project, tables, files and jobs; other projects and jobs only when the name has a digit, hyphen, space or underscore), and anything shaped like a file, id, snake_case name or version.

Dashboard language (Settings, English or Arabic): state in `LanguageProvider` (`lib/i18n.tsx`), never part of the URL. `useSetLanguage` changes it at once and saves it in the `language` cookie; the root layout and page titles read that cookie (`lib/server-language.ts`), so a reload starts in the right language. `proxy.ts` only redirects old `/en/...` and `/ar/...` links. `useI18n` (`lib/i18n.tsx`) gives `tr` (fixed texts), `rich` (with elements inside), `msg` (server texts, translated when known) and `time`. Texts are written in English in the components; their Arabic versions are in `lib/arabic.ts`, and a missing one is a type error. CSS uses logical properties (`margin-inline-start`, not `margin-left`), so layouts mirror by themselves. Data, names, logs, measured results of exports and the PDF report stay English. It does not change chat replies: those follow the language of each message.
