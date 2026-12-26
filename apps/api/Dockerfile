# Build a partir da raiz do repositório: docker compose build api
FROM node:26-alpine AS build
RUN npm install -g pnpm@12.29.0
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter @jamalia/api
COPY apps/api apps/api
RUN pnpm --filter @jamalia/api build \
  && pnpm --filter @jamalia/api deploy --prod /out \
  && cp -r apps/api/dist apps/api/drizzle /out/

FROM node:26-alpine
# git guarda o histórico das revisões de cada servidor (REVISIONS_DIR, no volume /data).
RUN apk add --no-cache git && mkdir -p /data/revisions && chown -R node:node /data
ENV NODE_ENV=production REVISIONS_DIR=/data/revisions
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
