# syntax=docker/dockerfile:1

# ---- build stage: install everything and build the web UI ----
FROM node:24-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.server.json tsconfig.web.json vite.config.ts ./
COPY server ./server
COPY shared ./shared
COPY web ./web
RUN npm run build

# ---- runtime stage ----
FROM node:24-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist
COPY server ./server
COPY shared ./shared
COPY tsconfig.server.json ./

# HOST must be 0.0.0.0 inside a container, otherwise the app binds to
# 127.0.0.1 and is unreachable through the published port.
ENV HOST=0.0.0.0 \
    PORT=8787 \
    TORRENT_WIRE_DATA_DIR=/app/data

RUN mkdir -p /app/data && chown -R node:node /app/data
USER node

EXPOSE 8787
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# tsx runs the TypeScript server directly; --import keeps everything in one
# process so SIGTERM reaches the app's graceful shutdown handler.
CMD ["node", "--import", "tsx", "server/index.ts"]
