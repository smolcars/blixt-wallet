ARG LIGHTNING_BOX_REPO=https://github.com/hsjoberg/lightning-box.git
ARG LIGHTNING_BOX_REF=master

FROM node:24-trixie AS builder
ARG LIGHTNING_BOX_REPO
ARG LIGHTNING_BOX_REF

RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*

WORKDIR /app
RUN git clone --depth 1 --branch "${LIGHTNING_BOX_REF}" "${LIGHTNING_BOX_REPO}" /app

# Load runtime config from a mounted JSON file so host/port/LND settings can
# change without rebuilding the image.
COPY lightning-box-config.ts /app/config/config.ts

# Allow persisting the SQLite database in a Docker named volume while keeping
# WORKDIR /app so ./migrations and ./proto resolve unchanged.
RUN node -e 'const fs = require("fs"); const p = "/app/src/db/db.ts"; const src = fs.readFileSync(p, "utf8"); const next = src.replace("\"./database.db\"", "process.env.LIGHTNING_BOX_DB_PATH ?? \"./database.db\""); if (src === next) throw new Error("Expected ./database.db in src/db/db.ts"); fs.writeFileSync(p, next);'

ENV PATH="/app/node_modules/.bin:${PATH}"
RUN npm ci
RUN npm run proto
RUN npm run build
RUN cp src/proto.js dist/src/proto.js
RUN npm prune --omit=dev

FROM node:24-trixie-slim
WORKDIR /app
COPY --from=builder /app/package.json /app/package-lock.json /app/
COPY --from=builder /app/node_modules /app/node_modules
COPY --from=builder /app/dist /app/dist
COPY --from=builder /app/proto /app/proto
COPY --from=builder /app/migrations /app/migrations
COPY --from=builder /app/scripts /app/scripts

RUN mkdir -p /data && chown -R node:node /app /data
USER node

EXPOSE 8081
CMD ["node", "dist/src/server.js"]
