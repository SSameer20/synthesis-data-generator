- Scaffefold simple node + ts backend and simple next js client

## Dataset pipeline (`server/src/pipeline/`, LangGraph)

```
POST /api/runs -> guardrail -> research -> plan -> generator x N (5 in parallel) -> CSV files
```

| Step | File | Does |
| --- | --- | --- |
| guardrail | `guardrail.ts` | Redacts PII (email, card, IP, SSN, phone), then LLM blocks prompt injection |
| research | `research.ts`, `schema.ts` | LLM writes tables, columns, rules, keys, row counts; code validates and sends problems back |
| plan | `orchestrator.ts` | Creates the version folder, splits tables into 1000-row batches |
| generator | `generator.ts` | Reads the version schema, gets 100 rows per LLM call, validates cells, appends to CSV |

- Code fills PKs, FKs, uuids and unique integers; the LLM fills the rest.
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
