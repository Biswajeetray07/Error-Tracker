# Tracewise dashboard: built with Vite, served by nginx, which also forwards
# /api to the api container (one origin, so the login cookie just works).
# Build from the repo root:  docker build -f frontend/Dockerfile -t tracewise-dashboard .
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM nginx:stable-alpine
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
