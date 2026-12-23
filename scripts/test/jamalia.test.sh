#!/usr/bin/env bash
# Testes do scripts/jamalia.sh. O PATH só tem ferramentas básicas e versões falsas de docker,
# ss, curl e sudo, que anotam as chamadas: nada sobe nem é apagado de verdade.
# Os scripts falsos são escritos entre aspas simples de propósito: as variáveis expandem quando rodam.
# shellcheck disable=SC2016
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$RAIZ/scripts/jamalia.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
BIN="$TMP/bin"
LOG="$TMP/chamadas.log"
mkdir -p "$BIN"

for t in bash awk sed od tr head tail df stat id mktemp chmod mv cp mkdir rm cat grep dirname sleep cut; do
  ln -s "$(command -v "$t")" "$BIN/$t"
done
falso() {
  printf '#!/usr/bin/env bash\nprintf "%%s %%s\\n" "%s" "$*" >>"$FAKE_LOG"\n%s\n' "$1" "$2" >"$BIN/$1"
  chmod +x "$BIN/$1"
}
DOCKER_FALSO='
[[ " $* " != *" prune "* && " $* " != *" system "* ]] || echo "docker $*" >>"$FAKE_PROIBIDO"
case "$1 ${2:-}" in
  "info "*) [[ -z "${FAKE_DOCKER_INFO_ERRO:-}" ]] || { echo "$FAKE_DOCKER_INFO_ERRO" >&2; exit 1; }; echo 27.5.1 ;;
  "compose version") [[ -z "${FAKE_SEM_COMPOSE:-}" ]] || exit 1; echo "Docker Compose version v2.30.0" ;;
  "ps "* | "volume ls" | "network ls" | "image ls")
    if [[ "$*" == *working_dir* ]]; then printf "%s" "${FAKE_PASTA:-}"
    elif [[ " $* " == *" -q "* && "$1" == volume && -n "${FAKE_VOLUMES+x}" ]]; then printf "%s" "$FAKE_VOLUMES"
    elif [[ " $* " == *" -q "* ]]; then printf "%s" "${FAKE_IDS:-}"; else printf "%s" "${FAKE_PORTS:-}"; fi ;;
esac'
falso docker "$DOCKER_FALSO"
falso ss 'printf "%s" "${FAKE_SS:-}"'
falso curl 'exit 0'
falso sudo 'echo "sudo $*" >>"$FAKE_PROIBIDO"'
touch "$TMP/docker.sock"

falhas=0
ok() { printf '  ok  %s\n' "$1"; }
espera() {
  local desc="$1"
  shift
  if "$@"; then ok "$desc"; else
    printf '  FALHOU  %s\n' "$desc"
    sed 's/^/        | /' "$TMP/saida" | tail -n 15
    falhas=$((falhas + 1))
  fi
}
tem() { grep -qF -- "$2" "$1"; }
nao_tem() { ! grep -qF -- "$2" "$1"; }

# roda [VAR=valor ...] -- argumentos do script. Saída em $TMP/saida, código em $RC.
roda() {
  local vars=()
  while [[ "$1" != -- ]]; do vars+=("$1") && shift; done
  shift
  : >"$LOG"
  RC=0
  env -i PATH="$BIN" HOME="$TMP/home" USER=teste FAKE_LOG="$LOG" FAKE_PROIBIDO="$TMP/proibido" JAMALIA_MEMINFO="$TMP/meminfo" \
    JAMALIA_DOCKER_SOCK="$TMP/docker.sock" JAMALIA_MIN_DISK_MB=1 JAMALIA_ESPERA_API_S=2 "${vars[@]}" \
    bash "$SCRIPT" "$@" >"$TMP/saida" 2>&1 </dev/null || RC=$?
}
memoria() { printf 'MemTotal: 16000000 kB\nMemAvailable: %s kB\n' "$1" >"$TMP/meminfo"; }
mkdir -p "$TMP/home"
memoria 8000000
ENV="$TMP/inst.env"
OPCS=(--env "$ENV" --prefixo teste-x --porta-web 18120 --porta-api 18130 --porta-banco 15440 --porta-wings 18140 --porta-sftp 12022 --pasta-wings "$TMP/wings")

echo "E1-03: checagens antes de instalar"
rm "$BIN/docker"
roda -- instalar "${OPCS[@]}"
espera "sem Docker: para e explica" test "$RC" -ne 0
espera "sem Docker: mensagem com o link de instalação" tem "$TMP/saida" "Docker não encontrado"
espera "sem Docker: não cria o .env" test ! -e "$ENV"
falso docker "$DOCKER_FALSO"

roda FAKE_DOCKER_INFO_ERRO="permission denied while trying to connect to the Docker daemon socket" -- instalar "${OPCS[@]}"
espera "Docker sem permissão: mostra o comando com sudo para o dono" tem "$TMP/saida" "sudo usermod -aG docker teste"
espera "Docker sem permissão: o script não roda sudo" nao_tem "$LOG" "sudo "

roda FAKE_SEM_COMPOSE=1 -- verificar "${OPCS[@]}"
espera "sem Compose v2: explica" tem "$TMP/saida" "Falta o Docker Compose v2"

memoria 1000000
roda -- verificar "${OPCS[@]}"
espera "pouca memória: mostra livre e mínimo" tem "$TMP/saida" "Memória livre: 976 MiB. O mínimo é 3072 MiB"
memoria 8000000

roda JAMALIA_MIN_DISK_MB=999999999 -- verificar "${OPCS[@]}"
espera "pouco disco: explica" tem "$TMP/saida" "O mínimo é 999999999 MiB"

roda FAKE_SS="LISTEN 0 4096 127.0.0.1:18130 0.0.0.0:*" -- instalar "${OPCS[@]}"
espera "porta ocupada: para" test "$RC" -ne 0
espera "porta ocupada: diz qual porta e a opção para trocar" tem "$TMP/saida" "A porta 18130 (API) já está em uso por outro programa. Escolha outra com --porta-api N."
espera "porta ocupada: nada sobe" nao_tem "$LOG" "compose --project-directory"
espera "porta ocupada: não cria o .env" test ! -e "$ENV"

roda FAKE_IDS="abc123" -- instalar "${OPCS[@]}"
espera "prefixo já usado por outra instalação na máquina: para" bash -c "test $RC -ne 0 && grep -q \"Já existe uma instalação com o prefixo 'teste-x'\" '$TMP/saida'"
espera "prefixo já usado: nada sobe" nao_tem "$LOG" "compose --project-directory"
roda FAKE_SS="LISTEN 0 4096 127.0.0.1:18130 0.0.0.0:*" FAKE_PORTS="127.0.0.1:18130->3000/tcp" -- verificar "${OPCS[@]}"
espera "instalação nova: porta usada por outra instalação com o mesmo prefixo conta como ocupada" test "$RC" -ne 0

roda -- verificar --env "$ENV" --prefixo "Com Espaço"
espera "prefixo inválido é recusado" tem "$TMP/saida" "Prefixo inválido"
roda -- verificar --env "$ENV" --porta-web 8130 --porta-api 8130
espera "porta repetida é recusada" tem "$TMP/saida" "A porta 8130 está repetida"

echo "E1-01 e E1-04: instalar"
roda -- instalar "${OPCS[@]}"
espera "instala" test "$RC" -eq 0
espera ".env só para o dono (600)" test "$(stat -c %a "$ENV")" = 600
for par in JAMALIA_DB_PASSWORD:48 JAMALIA_SETUP_TOKEN:48 JAMALIA_SECRET_KEY:64; do
  v="$(sed -n "s/^${par%%:*}=//p" "$ENV")"
  espera "${par%%:*} gerada com ${par##*:} caracteres" test "${#v}" -eq "${par##*:}"
  espera "${par%%:*} não aparece na saída" nao_tem "$TMP/saida" "$v"
  espera "${par%%:*} não vai por argumento de comando" nao_tem "$LOG" "$v"
done
espera "avisa onde estão as chaves" tem "$TMP/saida" "Senhas e chaves novas em $ENV"
espera "avisa que a chave não pode ser perdida" tem "$TMP/saida" "guarde uma cópia da JAMALIA_SECRET_KEY fora desta máquina e não a perca"
espera "prefixo e portas vão para o .env" bash -c "grep -qx JAMALIA_INSTANCE=teste-x '$ENV' && grep -qx JAMALIA_API_PORT=18130 '$ENV' && grep -qx JAMALIA_WINGS_SFTP_PORT=12022 '$ENV'"
espera "painel com as telas reais" grep -qx JAMALIA_WEB_SIMULADO=false "$ENV"
espera "pasta do Wings criada só para o dono (700)" test "$(stat -c %a "$TMP/wings")" = 700
espera "sobe com o .env desta instalação" tem "$LOG" "docker compose --project-directory $RAIZ --env-file $ENV -f $RAIZ/docker-compose.yml up -d --build"
espera "mostra o endereço do painel" tem "$TMP/saida" "Painel: http://localhost:18120"
espera "diz que não mexe em roteador nem firewall" tem "$TMP/saida" "não abre portas no roteador nem no firewall"

antes="$(grep -E '^JAMALIA_(DB_PASSWORD|SETUP_TOKEN|SECRET_KEY)=' "$ENV")"
roda -- instalar --env "$ENV"
espera "instalar de novo mantém as senhas e a chave" test "$antes" = "$(grep -E '^JAMALIA_(DB_PASSWORD|SETUP_TOKEN|SECRET_KEY)=' "$ENV")"
espera "instalar de novo usa o prefixo do .env" grep -qx JAMALIA_INSTANCE=teste-x "$ENV"
roda -- instalar --env "$ENV" --prefixo outro
espera "não troca o prefixo de uma instalação existente" tem "$TMP/saida" "já é da instalação 'teste-x'"
roda FAKE_IDS="abc123" FAKE_SS="LISTEN 0 4096 127.0.0.1:18130 0.0.0.0:*" FAKE_PORTS="127.0.0.1:18130->3000/tcp" -- verificar --env "$ENV"
espera "instalar de novo: a porta da própria instalação não conta como ocupada" test "$RC" -eq 0

ENV2="$TMP/outra.env"
roda -- instalar --env "$ENV2" --prefixo teste-y --porta-web 18121 --porta-api 18131 --porta-banco 15441 --porta-wings 18141 --porta-sftp 12023 --pasta-wings "$TMP/wings2"
espera "outra instalação ganha chaves diferentes" test "$(sed -n 's/^JAMALIA_SECRET_KEY=//p' "$ENV")" != "$(sed -n 's/^JAMALIA_SECRET_KEY=//p' "$ENV2")"

echo "Revisor: .env feito à mão em outra cópia do repositório"
ENVM="$TMP/mao.env"
cp "$RAIZ/.env.example" "$ENVM"
sed -i 's/^JAMALIA_INSTANCE=.*/JAMALIA_INSTANCE=teste-m/' "$ENVM"
roda FAKE_IDS="abc123" -- instalar --env "$ENVM" --pasta-wings "$TMP/wings-m"
espera ".env feito à mão com prefixo de outra instalação: para" test "$RC" -ne 0
espera ".env feito à mão com prefixo de outra instalação: não sobe nada" nao_tem "$LOG" " up -d"
espera ".env feito à mão com prefixo de outra instalação: diz como trocar" tem "$TMP/saida" "Troque o JAMALIA_INSTANCE nesse arquivo"
roda -- instalar --env "$ENVM" --pasta-wings "$TMP/wings-m"
espera ".env feito à mão com prefixo livre: instala" test "$RC" -eq 0
roda FAKE_IDS="abc123" FAKE_PASTA="/outra/copia" -- instalar --env "$ENV"
espera ".env com senha, mas containers subidos de outra pasta: para" test "$RC" -ne 0
espera ".env com senha, mas containers subidos de outra pasta: não sobe nada" nao_tem "$LOG" " up -d"
roda FAKE_IDS="abc123" FAKE_PASTA="$RAIZ" -- instalar --env "$ENV"
espera ".env com senha e containers desta pasta: instala de novo" test "$RC" -eq 0

echo "Revisor: variável JAMALIA_* exportada no terminal"
falso docker 'printf "amb=%s %s\n" "${JAMALIA_INSTANCE:-}" "$*" >>"$FAKE_LOG"'"$DOCKER_FALSO"
roda JAMALIA_INSTANCE=outra -- instalar "${OPCS[@]}"
espera "instalar com JAMALIA_INSTANCE=outra no terminal: o Compose não troca de instalação" \
  bash -c "grep -E '^amb=.* compose .* up -d' '$LOG' >/dev/null && ! grep -E '^amb=outra compose ' '$LOG' | grep -qvE -- '(-p|--project-name) teste-x'"
falso docker 'printf "projeto=%s %s\n" "${COMPOSE_PROJECT_NAME:-}" "$*" >>"$FAKE_LOG"'"$DOCKER_FALSO"
roda COMPOSE_PROJECT_NAME=outra -- instalar "${OPCS[@]}"
espera "instalar com COMPOSE_PROJECT_NAME=outra no terminal: o projeto é o prefixo do .env" grep -qE '^projeto=teste-x compose .* up -d' "$LOG"
falso docker "$DOCKER_FALSO"

echo "Revisor rodada 8: sem o registro da dona, só prova positiva vale"
ENVR="$TMP/r8.env"
REGR="$TMP/home/.local/state/jamalia/instalacoes/teste-r"
roda -- instalar --env "$ENVR" --prefixo teste-r --porta-web 18600 --porta-api 18601 --porta-banco 15600 --porta-wings 18602 --porta-sftp 12600 --pasta-wings "$TMP/wings-r"
espera "instalar grava a dona (este .env e esta pasta), só para o dono ler" \
  bash -c "test $RC -eq 0 && grep -qx 'env=$ENVR' '$REGR' && grep -qx 'raiz=$(cd "$RAIZ" && pwd -P)' '$REGR' && test \"\$(stat -c %a '$REGR')\" = 600"
# Outra cópia usa uma cópia do .env de verdade (com as senhas), e a instalação é de antes do registro.
ENVRC="$TMP/r8-copia.env"
cp "$ENVR" "$ENVRC"
rm -f "$REGR"
roda FAKE_IDS="" FAKE_VOLUMES="vol-r" -- verificar --env "$ENVRC"
espera "item 3: só o volume do banco e sem registro: outra cópia não passa no verificar" \
  bash -c "test $RC -ne 0 && grep -q 'Não dá para saber de que pasta é a instalação' '$TMP/saida'"
espera "item 3: a recusa diz como provar a pasta" tem "$TMP/saida" "docker compose -p teste-r --env-file $ENVRC up -d"
roda FAKE_IDS="" FAKE_VOLUMES="vol-r" -- instalar --env "$ENVRC"
espera "item 3: só o volume do banco e sem registro: o instalar não sobe o banco nem grava registro" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG' && test ! -e '$REGR'"
roda FAKE_IDS="jogo-r" FAKE_PASTA="" FAKE_VOLUMES="vol-r" -- instalar --env "$ENVRC"
espera "item 1: servidor de jogo parado, sem a pasta de origem, não prova que a pasta é a dona" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG' && test ! -e '$REGR'"
roda FAKE_IDS="" FAKE_VOLUMES="vol-r" -- instalar --env "$ENVR"
espera "origem incerta: o instalar recusa também com o .env original, sem adivinhar" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG'"
roda FAKE_IDS="api-r jogo-r" FAKE_PASTA="$RAIZ" FAKE_VOLUMES="vol-r" -- instalar --env "$ENVR"
espera "sem registro, com o painel subido desta pasta: instala de novo e grava a dona" \
  bash -c "test $RC -eq 0 && grep -qx 'env=$ENVR' '$REGR'"
roda FAKE_IDS="" FAKE_VOLUMES="vol-r" -- instalar --env "$ENVRC"
espera "com o registro gravado, a cópia do .env em outro arquivo continua recusada" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG'"
roda FAKE_IDS="" FAKE_VOLUMES="vol-r" -- verificar --env "$ENVR"
espera "com o registro gravado, a dona passa no verificar só com o volume" test "$RC" -eq 0
espera "item 4: o script tem permissão de execução (o README chama scripts/jamalia.sh direto)" test -x "$SCRIPT"

echo "Regras gerais"
espera "o script não chama prune" bash -c "! grep -qE 'docker[^#]*prune' '$SCRIPT'"
espera "em nenhum teste rodou sudo, prune ou docker system" test ! -e "$TMP/proibido"

if ((falhas)); then
  echo "$falhas teste(s) falharam."
  exit 1
fi
echo "Todos os testes do script de instalação passaram."
