- Scaffefold simple node + ts backend and simple next js client

## Dataset pipeline (`server/src/pipeline/`, LangGraph)

```
POST /api/runs -> guardrail -> research -> plan -> generator x N (5 in parallel) -> CSV files
```

| Step | File | Does |
| --- | --- | --- |
| guardrail | `guardrail.ts` | Redacts PII (email, card, IP, SSN, phone), then LLM blocks prompt injection |
| research | `research.ts`, `schema.ts` | LLM writes tables, keys, constraints, string templates, row counts; code validates and sends problems back |
| plan | `orchestrator.ts` | Creates the version folder, splits tables into 1000-row batches |
| generator | `generator.ts` | Reads the version schema, fills rows in code, appends to CSV. One LLM call per table that has free text |

- Tokens do not grow with rows: code fills keys, numbers, dates, categories and templated strings (`template.ts`, faker).
- The LLM writes free text once per table: `TEXT_POOL_ROWS` (default 50) rows, reused in larger tables. Tables up to 20 rows with categories or numbers are LLM-written too.
- `llm.ts` calls OpenAI (`OPENAI_API_KEY`; `OPENAI_MODEL`, default `gpt-6-luna`) and retries on rate limits.
- Limit: 100,000 rows per run.

```
data/                  (git-ignored, override with DATA_DIR)
  project-ab12cd34/
    schema.json        latest schema
    v1/
      schema.json      schema used for v1
      user.csv
      subscription.csv
```

## API

- `POST /api/runs` `{ "prompt": "..." }`: new project. Add `"project": "project-..."` to create its next version. Returns `runId`.
- `GET /api/runs/:id`: `running`, `done`, `partial` (some batches failed, FKs may point to missing rows), `rejected` or `failed`.
- `GET /api/files`: data folder as a tree.
- `GET /api/files/table?path=&page=&search=`: 50 parsed CSV rows.
- `GET /api/files/raw?path=`: the file itself.

## Dashboard (`client/`)

Sidebar: Generate, and the data folder tree. Main area: prompt form with run progress, CSV table (search, paging, download) or schema view. No auth; demo only.
