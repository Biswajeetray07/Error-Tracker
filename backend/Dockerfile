# Tracewise API and worker: one image, two commands (see docker-compose.yml).
# Build from the repo root, because the backend needs the SDK next to it:
#   docker build -f backend/Dockerfile -t tracewise-backend .
FROM node:24-bookworm-slim

# Everything runs as the unprivileged "node" user
RUN mkdir /app && chown node:node /app
USER node
WORKDIR /app

# 1. The SDK: the backend imports its PII scrubber from tracewise-sdk/scrub
COPY --chown=node:node sdk/package.json sdk/package-lock.json sdk/
RUN cd sdk && npm ci --no-audit --no-fund
COPY --chown=node:node sdk/ sdk/
RUN cd sdk && npm run build

# 2. The backend. Dev dependencies stay: tsx runs the TypeScript, and the
#    index scripts can run inside the container (docker compose exec api npm run ai:index)
COPY --chown=node:node backend/package.json backend/package-lock.json backend/
RUN cd backend && npm ci --no-audit --no-fund
COPY --chown=node:node backend/ backend/
WORKDIR /app/backend
# The image is only built if the code typechecks
RUN npm run typecheck

ENV NODE_ENV=production
EXPOSE 4000
# The worker overrides this with: node_modules/.bin/tsx src/worker.ts
CMD ["node_modules/.bin/tsx", "src/server.ts"]
