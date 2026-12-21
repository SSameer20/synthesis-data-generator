# API server. Build context: server/
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
ENV NODE_ENV=production PORT=4000 \
    DATA_DIR=/state/data \
    API_CONFIG=/state/config/api.config.json \
    TARGETS_CONFIG=/state/config/targets.config.json \
    LOCAL_LLM_URL=http://host.docker.internal:11434
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Config holds keys and passwords, so it stays outside DATA_DIR, which /api/files serves.
RUN mkdir -p /state/data /state/config && chown -R node:node /state
USER node
VOLUME /state
EXPOSE 4000
HEALTHCHECK --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:4000/api/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/index.js"]
