# The public front door: Caddy (automatic HTTPS) + the built dashboard.
# Built by deploy/docker-compose.yml from the repo root.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
# The setup snippets in the dashboard tell the SDKs to send to this address
ARG DOMAIN
RUN test -n "$DOMAIN" || (echo "DOMAIN is not set (deploy/.env)" && exit 1)
ENV VITE_TRACEWISE_ENDPOINT=https://${DOMAIN}
RUN npm run build

FROM caddy:2-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv
