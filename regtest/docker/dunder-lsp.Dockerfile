ARG DUNDER_LSP_REPO=https://github.com/hsjoberg/dunder-lsp.git
ARG DUNDER_LSP_REF=master

FROM node:24-trixie AS builder
ARG DUNDER_LSP_REPO
ARG DUNDER_LSP_REF

RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*

WORKDIR /app
RUN git clone --depth 1 --branch "${DUNDER_LSP_REF}" "${DUNDER_LSP_REPO}" /app

ENV PATH="/app/node_modules/.bin:${PATH}"
RUN npm ci
RUN npm run proto
RUN cd src/services/admin/react-admin && npm ci --legacy-peer-deps
RUN npm run build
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

EXPOSE 8080
CMD ["node", "--max-http-header-size=32768", "dist/server.js"]
