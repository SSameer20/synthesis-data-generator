# synthesis-data-generator

Two independent npm packages (no root package/workspace). Goals: `ARCHITECTURE.md`.

- `server/`: Node + TypeScript (ESM), Express 5. Entry `src/index.ts`, port 4000 (`PORT`). Routes: `GET /api/health`, `/api/conversations`, `/api/attachments`, `/api/settings`, `PATCH`/`DELETE /api/projects/:name`, `DELETE /api/conversations/:id`, `GET /api/files`, `/api/files/table`, `/api/files/raw`. Dataset pipeline in `src/pipeline/` (see `ARCHITECTURE.md`).
- `client/`: Next.js App Router + TypeScript, port 3000. Dashboard in `components/`, API calls in `lib/api.ts`. `next.config.ts` rewrites `/api/*` to the server (`API_URL`, default `http://localhost:4000`, read at build time for `npm start`), so no CORS setup.

Run both in dev: `./dev.sh`. Or inside each package: `npm install`, `npm run dev`, `npm run build`, `npm start`.

Server scripts load `server/.env` via Node `--env-file-if-exists` (no dotenv); needs `OPENAI_API_KEY` unless a key is saved in Settings (`server/api.config.json`, git-ignored); optional `OPENAI_MODEL`, `GEMINI_API_KEY`, `GEMINI_MODEL`. Restart after editing `.env`.

Server relative imports need `.js` extension (NodeNext). Server tests: `npm test` (fake LLM, no API key). No lint yet.
