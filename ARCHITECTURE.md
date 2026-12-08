- Scaffefold simple node + ts backend and simple next js client

## Dataset pipeline (`server/src/pipeline/`, LangGraph)

```
message -> guardrail -> intake -> (question or reply to user) or research -> plan -> generator x N (10 in parallel) -> merger -> CSV files
```

| Step | File | Does |
| --- | --- | --- |
| guardrail | `guardrail.ts` | Redacts PII (email, card, IP, SSN, phone), then LLM blocks prompt injection |
| intake | `intake.ts` | One LLM call: rewrites the request (typos, vague words), lists columns the user gave, asks a question if it cannot proceed, or just replies ("thanks") |
| research | `research.ts`, `schema.ts` | LLM writes tables, keys, constraints, string templates, row counts; code validates and sends problems back |
| plan | `orchestrator.ts` | Creates the version folder, splits tables into batches of 1000 rows and 50 columns. Ranges never overlap; the first batch of every table goes first |
| generator | `generator.ts` | Reads the version schema, fills its rows and columns in code, saves them as a part in `vN/.parts/`. One LLM call per table (per 50 columns) that has free text |
| merger | `merger.ts` | Checks the parts and joins them into one CSV per table, in row and column order. Rows missing any column are left out and reported. Deletes the parts |

- Tokens do not grow with rows: code fills keys, numbers, dates, categories and templated strings (`template.ts`, faker).
- The LLM writes free text once per table (per 50 columns in wider tables): `TEXT_POOL_ROWS` (default 50) rows, reused in larger tables. Tables up to 20 rows with categories or numbers are LLM-written too.
- `llm.ts` calls the provider chosen in Settings (`settings.ts`, `agent/model.ts`): OpenAI (`OPENAI_MODEL`, default `gpt-6-luna`) or Gemini (`GEMINI_MODEL`, default `gemini-3.5-flash-lite`). A key saved in `server/api.config.json` (git-ignored) wins over `.env`; read on every call.
- Limit: 100,000 rows per run.
- `required.ts`: a schema that drops a user's column, or an existing column not asked to be removed, is sent back. Only optional columns (and foreign keys) may be empty.
- `conversation.ts`: agent memory per project. The answer to a question is the next message, so it survives restarts. At most 2 questions in a row. Finished conversations over 6000 characters are summarized.
- `diagram.ts`: draws a project's tables as Mermaid code from its schema. Proposed schemas and architecture diagrams are Mermaid code from intake. The chat renders them with `mermaid`.
- `log.ts`: every LLM call (model, tokens, instructions, input, output) and tool call (`data.tool`, `data.params`). Redacted text only.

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

## API

- `POST /api/conversations` `{ text, project?, attachments? }`: new chat. `POST /api/conversations/:id/messages`: next message, also to answer a question.
- `PATCH /api/conversations/:id` `{ title }`: rename a chat (1 to 60 characters).
- `GET /api/conversations`, `GET /api/conversations/:id`: poll until the last message is not `running`. Other states: `needs_input`, `replied`, `done`, `partial` (some batches failed, FKs may point to missing rows), `rejected`, `failed`.
- `POST /api/attachments?name=`: file as body (max 5 MB), returns its text to send with a message.
- `GET`, `PUT /api/settings`: provider and key. Keys are never returned.
- `PATCH /api/projects/:name` `{ "name": "..." }`: rename. 409 if the name is taken or the project is busy.
- `GET /api/files`: data folder as a tree.
- `GET /api/files/table?path=&page=&search=`: 50 parsed CSV rows.
- `GET /api/files/raw?path=`: the file itself.

## Dashboard (`client/`)

`/` new chat, `/<conversation-id>` chat, `/files/<path>` CSV, schema or log view, `/settings`. Sidebar: chats with status marks, data folder tree. Light theme only. No auth; demo only.
