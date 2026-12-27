#!/usr/bin/env bash
# Testes de ponta a ponta do painel (Playwright) contra a API real.
# Sobe um PostgreSQL temporário, a API e o painel em portas livres desta máquina e apaga só o que criou.
# Antes rode "pnpm build". Capturas e vídeos ficam em apps/web/test-results.
set -euo pipefail
cd "$(dirname "$0")/.."

container="jamalia-e2e-postgres-$$"
password="$(openssl rand -hex 16)"
setup_token="$(openssl rand -hex 24)"
# O git das revisões de cada servidor fica numa pasta temporária, apagada no fim.
revisions_dir="$(mktemp -d /tmp/jamalia-e2e-revisoes.XXXXXX)"
pids=()
free_port() { python3 -c "import socket; s=socket.socket(); s.bind((\"127.0.0.1\", 0)); print(s.getsockname()[1])"; }
wait_http() { for _ in $(seq 60); do curl -fs -o /dev/null "$1" && return 0; sleep 1; done; echo "Não respondeu: $1" >&2; return 1; }

cleanup() {
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  docker rm -f "$container" >/dev/null 2>&1 || true
  rm -rf "$revisions_dir"
}
trap cleanup EXIT

echo "==> PostgreSQL temporário ($container)"
docker run -d --rm --quiet --name "$container" --label io.jamalia.managed=true --label io.jamalia.purpose=e2e \
  -e POSTGRES_USER=jamalia -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB=jamalia_e2e \
  -p 127.0.0.1::5432 postgres:17-alpine >/dev/null
# A imagem do Postgres liga um banco provisório (só por socket) para criar o jamalia_e2e e reinicia.
# Por isso a espera usa TCP, como os testes: só responde depois do reinício. Desiste em 60 s.
for i in $(seq 60); do
  docker exec "$container" pg_isready -q -h 127.0.0.1 -U jamalia -d jamalia_e2e && break
  if [ "$i" = 60 ]; then echo "O PostgreSQL temporário não subiu em 60 s." >&2; exit 1; fi
  sleep 1
done
db_port="$(docker port "$container" 5432/tcp | head -1 | cut -d: -f2)"

wings_port="$(free_port)"
api_port="$(free_port)"
# O Wings de teste também responde como a API do Paper e avisa a API em /api/remote, como o Wings real.
echo "==> Wings de teste em 127.0.0.1:$wings_port"
node apps/web/e2e/wings-falso.cjs "$wings_port" &
pids+=($!)

echo "==> API em 127.0.0.1:$api_port"
DATABASE_URL="postgres://jamalia:${password}@127.0.0.1:${db_port}/jamalia_e2e" SETUP_TOKEN="$setup_token" \
  SECRET_KEY="$(openssl rand -hex 32)" WINGS_HOST=127.0.0.1 REVISIONS_DIR="$revisions_dir" \
  WINGS_PANEL_URL="http://127.0.0.1:$api_port" PAPER_API_URL="http://127.0.0.1:$wings_port" \
  API_HOST=127.0.0.1 API_PORT="$api_port" LOG_LEVEL=warn node apps/api/dist/server.js &
pids+=($!)
wait_http "http://127.0.0.1:$api_port/api/v1/health"

web_port="$(free_port)"
echo "==> Painel em localhost:$web_port"
# Mesmo servidor da imagem Docker (output standalone), que precisa dos arquivos estáticos ao lado.
standalone=apps/web/.next/standalone
rm -rf "$standalone/apps/web/.next/static" && cp -r apps/web/.next/static "$standalone/apps/web/.next/static"
JAMALIA_API_URL="http://127.0.0.1:$api_port" HOSTNAME=127.0.0.1 PORT="$web_port" node "$standalone/apps/web/server.js" &
pids+=($!)
wait_http "http://127.0.0.1:$web_port/entrar"

echo "==> Playwright"
cd apps/web
# Capturas dos testes do Revisor (QA_OUT): por padrão junto das outras, em test-results.
mkdir -p "${QA_OUT:=$PWD/test-results}"
JAMALIA_E2E_URL="http://localhost:$web_port" JAMALIA_E2E_SETUP_TOKEN="$setup_token" \
  JAMALIA_E2E_WINGS_PORT="$wings_port" QA_OUT="$QA_OUT" pnpm exec playwright test "$@"
