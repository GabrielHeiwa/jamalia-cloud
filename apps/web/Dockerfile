# Build a partir da raiz do repositório: docker compose build web
FROM node:26-alpine AS build
RUN npm install -g pnpm@12.29.0
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @jamalia/web
COPY apps/web apps/web
# "false" usa as rotas reais da API para máquinas e servidores; o padrão usa dados simulados.
ARG NEXT_PUBLIC_JAMALIA_SIMULADO=true
ENV NEXT_PUBLIC_JAMALIA_SIMULADO=$NEXT_PUBLIC_JAMALIA_SIMULADO NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @jamalia/web build

FROM node:26-alpine
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
