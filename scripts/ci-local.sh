#!/usr/bin/env bash
# Roda as mesmas verificações do CI nesta máquina: formatação, tipos, build, testes e e2e do painel.
# Sobe um PostgreSQL temporário só para os testes e apaga apenas ele no final.
set -euo pipefail
cd "$(dirname "$0")/.."

container="jamalia-ci-postgres-$$"
password="$(openssl rand -hex 16)"

cleanup() { docker rm -f "$container" >/dev/null 2>&1 || true; }
trap cleanup EXIT

echo "==> Instalando dependências"
pnpm install --frozen-lockfile

echo "==> Formatação e lint (Biome)"
pnpm check

echo "==> Script de instalação"
bash scripts/test/jamalia.test.sh

echo "==> Tipos"
pnpm typecheck

echo "==> Build"
pnpm build

echo "==> PostgreSQL temporário ($container)"
docker run -d --rm --quiet --name "$container" --label io.jamalia.managed=true --label io.jamalia.purpose=ci \
  -e POSTGRES_USER=jamalia -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB=jamalia_test \
  -p 127.0.0.1::5432 postgres:17-alpine >/dev/null
# A imagem do Postgres liga um banco provisório (só por socket) para criar o jamalia_test e reinicia.
# Por isso a espera usa TCP, como os testes: só responde depois do reinício. Desiste em 60 s.
for i in $(seq 60); do
  docker exec "$container" pg_isready -q -h 127.0.0.1 -U jamalia -d jamalia_test && break
  if [ "$i" = 60 ]; then echo "O PostgreSQL temporário não subiu em 60 s." >&2; exit 1; fi
  sleep 1
done
port="$(docker port "$container" 5432/tcp | head -1 | cut -d: -f2)"

echo "==> Testes"
DATABASE_URL="postgres://jamalia:${password}@127.0.0.1:${port}/jamalia_test" pnpm test

echo "==> Painel de ponta a ponta (Playwright)"
# O teste de duas sessões do Revisor cria o dono pelo primeiro uso, como o painel.spec.ts.
# Só um dono cabe num banco, então ele roda à parte, com banco, API e Wings de teste novos.
scripts/e2e-web.sh --grep-invert "duas sessões independentes"

echo "==> Duas sessões do Revisor (Playwright, banco novo)"
scripts/e2e-web.sh e2e/duas-sessoes.spec.ts

echo "==> Contrato do painel com a API (console, arquivos e jogadores)"
(cd apps/web && node e2e/contrato.cjs)

echo "==> Tudo verde"
