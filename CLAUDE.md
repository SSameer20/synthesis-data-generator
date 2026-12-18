# synthesis-data-generator

Two independent npm packages (no root package/workspace). Goals: `ARCHITECTURE.md`.

- `server/`: Node + TypeScript (ESM), Express 5. Entry `src/index.ts`, port 4000 (`PORT`). Routes: `GET /api/health`, `/api/conversations`, `/api/attachments`, `/api/settings`, `POST /api/settings/local-models`, `GET`/`PATCH`/`DELETE /api/projects/:name`, `GET /api/projects/:name/versions/:version`, `GET /api/projects/:name/versions/:version/insights`, `GET /api/projects/:name/download` (zip), `DELETE /api/conversations/:id`, `GET /api/targets`, `POST /api/connections`, `PATCH`/`DELETE /api/connections/:id`, `GET /api/connections/:id/databases`, `GET /api/connections/:id/schema`, `GET /api/projects/:name/capacity`, `PUT`/`DELETE /api/projects/:name/target`, `POST`/`GET /api/projects/:name/exports`, `GET`/`PATCH /api/exports/:id`, `GET /api/exports/:id/report` (PDF), `GET /api/jobs`, `GET /api/files`, `/api/files/table`, `/api/files/logs`, `/api/files/raw`. Dataset pipeline in `src/pipeline/`, ETL export to SQL Server/Postgres/MySQL in `src/etl/`; storage capacity checks for Postgres, SQL Server, Oracle, MySQL in `src/capacity/` (see `ARCHITECTURE.md`).
- `client/`: Next.js App Router + TypeScript, port 3000. Dashboard in `components/`, API calls in `lib/api.ts`. Pages in `app/`: everything is in `(app)/` with the sidebar (new chat at `/`); design rules in `DESIGN.md`, tokens at the top of `app/globals.css`, icons from Lucide via `components/icons.tsx`; the language (English or Arabic) is state in `lib/i18n.tsx`, saved in a cookie, never in the URL; put Arabic texts in `lib/arabic.ts`. `next.config.ts` rewrites `/api/*` to the server (`API_URL`, default `http://localhost:4000`, read at build time for `npm start`), so no CORS setup.

Run both in dev: `./dev.sh`. Or inside each package: `npm install`, `npm run dev`, `npm run build`, `npm start`.

Server scripts load `server/.env` via Node `--env-file-if-exists` (no dotenv); needs `OPENAI_API_KEY` unless a key or a local model (Ollama or another OpenAI-compatible server) is saved in Settings (`server/api.config.json`, git-ignored); optional `OPENAI_MODEL`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `LOCAL_LLM_URL`, `LOCAL_LLM_MODEL`, `MAX_ROWS` (default 5,000,000 per run). Restart after editing `.env`.

Read CSVs through `server/src/pipeline/csv.ts` (indexed, streamed), never whole: files can have millions of rows.

Server relative imports need `.js` extension (NodeNext). Server tests: `npm test` (fake LLM, no API key); `PG_TEST_URL=postgresql://user@localhost:5432/postgres npm test` also runs the live ETL test (creates and drops `etltest_<pid>`, `etltest_<pid>_test_data` and `captest_<pid>` databases). Target connection strings are saved in `server/targets.config.json` (git-ignored). No lint yet.
