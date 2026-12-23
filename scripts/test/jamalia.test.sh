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

for t in bash awk sed od tr head tail df stat id mktemp chmod mv cp mkdir rm cat grep dirname sleep cut jq readlink; do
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
  "network inspect") exit 1 ;;
  "ps "* | "volume ls" | "network ls" | "image ls")
    if [[ "$*" == *environment_file* ]]; then printf "%s" "${FAKE_PASTA:-}" | awk -v e="${FAKE_ENVFILE:-}" "{ print \$0 \"|\" e }"
    elif [[ "$*" == *working_dir* ]]; then printf "%s" "${FAKE_PASTA:-}"
    elif [[ "$*" == *network=* ]]; then printf "%s" "${FAKE_ANTIGOS:-}"
    elif [[ " $* " == *" -q "* && "$1" == volume && -n "${FAKE_VOLUMES+x}" ]]; then printf "%s" "$FAKE_VOLUMES"
    elif [[ " $* " == *" -q "* ]]; then printf "%s" "${FAKE_IDS:-}"; else printf "%s" "${FAKE_PORTS:-}"; fi ;;
esac'
falso docker "$DOCKER_FALSO"
falso ss 'printf "%s" "${FAKE_SS:-}"'
# curl falso: a API desta instalação responde; endereços de fora só com FAKE_REMOTO_OK.
falso curl '
saida="" url="" corpo=0
while [[ $# -gt 0 ]]; do
  case "$1" in
  -o) saida="$2" && shift 2 ;;
  --data-binary) corpo=1 && shift 2 ;;
  -b | -c | -m | -w | -X | -H) shift 2 ;;
  -*) shift ;;
  *) url="$1" && shift ;;
  esac
done
((corpo == 0)) || { cat >>"$FAKE_CORPOS"; echo >>"$FAKE_CORPOS"; }
case "$url" in
*/api/v1/health) exit 0 ;;
*/api/v1/auth/login) code="${FAKE_LOGIN:-200}" resp="{}" ;;
*/api/v1/auth/logout) code=204 resp="" ;;
*/api/v1/machines) code="${FAKE_CADASTRO:-201}" resp="$(cat "$FAKE_RESPOSTA")" ;;
*/api/v1/machines/*) code=200 resp="{\"status\":\"online\"}" ;;
*) [[ -n "${FAKE_REMOTO_OK:-}" ]] || exit 6; exit 0 ;;
esac
[[ -z "$saida" ]] || printf "%s" "$resp" >"$saida"
printf "%s" "$code"'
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
# Os containers simulados (FAKE_PASTA) foram subidos com o mesmo --env do comando, como o script
# faz, a não ser que o teste diga outro arquivo em FAKE_ENVFILE.
roda() {
  local vars=() a env_cmd="$RAIZ/.env" anterior=""
  while [[ "$1" != -- ]]; do vars+=("$1") && shift; done
  shift
  for a in "$@"; do
    [[ "$anterior" != --env ]] || env_cmd="$a"
    anterior="$a"
  done
  [[ " ${vars[*]} " == *" FAKE_ENVFILE="* ]] || vars+=("FAKE_ENVFILE=$env_cmd")
  : >"$LOG"
  RC=0
  : >"$CORPOS"
  env -i PATH="$BIN" HOME="$TMP/home" USER=teste FAKE_LOG="$LOG" FAKE_PROIBIDO="$TMP/proibido" JAMALIA_MEMINFO="$TMP/meminfo" \
    FAKE_CORPOS="$CORPOS" FAKE_RESPOSTA="$TMP/resposta.json" \
    JAMALIA_DOCKER_SOCK="$TMP/docker.sock" JAMALIA_MIN_DISK_MB=1 JAMALIA_ESPERA_API_S=2 "${vars[@]}" \
    bash "$SCRIPT" "$@" >"$TMP/saida" 2>&1 <"${ENTRADA:-/dev/null}" || RC=$?
}
CORPOS="$TMP/corpos.log"
# config_wings <prefixo> <porta wings> <porta sftp> <pasta>: config.yml como o painel gera.
config_wings() {
  printf 'token: "token-da-maquina-123"\napi:\n  port: %s\nsystem:\n  root_directory: "%s"\n  sftp:\n    bind_port: %s\n' "$2" "$4" "$3"
  printf 'docker:\n  network:\n    name: "%s-wings"\nremote: "http://%s-api:3000"\n' "$1" "$1"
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
espera "a dica do comando wings repete o --env" tem "$TMP/saida" "scripts/jamalia.sh wings --env $ENV --usuario NOME"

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

echo "Subir, descer e estado"
touch "$TMP/wings/config.yml"
roda FAKE_IDS="abc123" -- descer --env "$ENV"
espera "descer para o Wings antes dos jogos" bash -c "grep -n 'docker-compose.wings.yml down' '$LOG' | grep -q '^[0-9]*:' && test \$(grep -n 'wings.yml down' '$LOG' | cut -d: -f1) -lt \$(grep -n '^docker stop' '$LOG' | cut -d: -f1)"
espera "descer só para jogos com as duas labels e io.jamalia.server" tem "$LOG" "docker ps -a --filter label=io.jamalia.server -q --filter label=io.jamalia.managed=true --filter label=io.jamalia.instance=teste-x"
espera "descer não apaga nada" nao_tem "$LOG" " rm "
roda -- subir --env "$ENV"
espera "subir sobe painel e Wings" bash -c "grep -q 'docker-compose.yml up -d' '$LOG' && grep -q 'docker-compose.wings.yml up -d' '$LOG'"
roda -- estado --env "$ENV"
espera "estado mostra jogos e API" bash -c "grep -q 'Servidores de jogo' '$TMP/saida' && grep -q 'API: respondendo' '$TMP/saida'"

echo "E1-02: ligar o Wings"
roda -- wings --env "$ENV2"
espera "sem --usuario: explica" tem "$TMP/saida" "Diga o usuário do dono com --usuario NOME"
config_wings teste-y 18141 12023 "$TMP/wings2" >"$TMP/config-y.yml"
jq -n --rawfile c "$TMP/config-y.yml" '{machine: {id: "m1"}, wingsConfig: $c}' >"$TMP/resposta.json"
printf 'senha-do-dono-456\n' >"$TMP/senha"
ENTRADA="$TMP/senha" roda -- wings --env "$ENV2" --usuario dono --nome "Casa" --endereco 192.168.0.10
espera "cadastra a máquina e liga o Wings" test "$RC" -eq 0
espera "config.yml na pasta do Wings, só para o dono (600)" test "$(stat -c %a "$TMP/wings2/config.yml" 2>/dev/null)" = 600
espera "a senha vai pela entrada do curl, não por argumento" bash -c "grep -q senha-do-dono-456 '$CORPOS' && ! grep -q senha-do-dono-456 '$LOG'"
espera "o token da máquina não aparece na saída" nao_tem "$TMP/saida" "token-da-maquina-123"
espera "cadastra com o Wings desta instalação, portas e pasta" bash -c "jq -e 'select(.wingsHost == \"teste-y-wings\" and .wingsPort == 18141 and .sftpPort == 12023 and .name == \"Casa\" and .address == \"192.168.0.10\" and .dataDir == \"$TMP/wings2\")' '$CORPOS' >/dev/null"
espera "sobe o Wings com o .env desta instalação" tem "$LOG" "docker compose --project-directory $RAIZ --env-file $ENV2 -f $RAIZ/docker-compose.wings.yml up -d"
espera "espera a máquina responder" tem "$TMP/saida" "Máquina 'Casa' respondendo ao painel"
espera "encerra a sessão do dono no painel no fim" tem "$LOG" "http://127.0.0.1:18131/api/v1/auth/logout"
rm "$TMP/wings2/config.yml"
ENTRADA="$TMP/senha" roda FAKE_CADASTRO=409 -- wings --env "$ENV2" --usuario dono
espera "nome repetido: explica como seguir" tem "$TMP/saida" "Já existe uma máquina chamada 'Esta máquina'"
espera "nome repetido: a dica repete o --env" tem "$TMP/saida" "scripts/jamalia.sh wings --env $ENV2 --config ARQUIVO"
espera "nome repetido: encerra a sessão do dono mesmo com erro" tem "$LOG" "/api/v1/auth/logout"
ENTRADA="$TMP/senha" roda FAKE_LOGIN=401 -- wings --env "$ENV2" --usuario dono
espera "senha errada: explica e não sobe nada" bash -c "grep -q 'Confira usuário e senha' '$TMP/saida' && ! grep -q 'wings.yml up' '$LOG'"
espera "senha errada: sem sessão aberta, não chama a saída" nao_tem "$LOG" "/api/v1/auth/logout"
config_wings teste-y 18999 12023 "$TMP/wings2" >"$TMP/config-errado.yml"
roda -- wings --env "$ENV2" --config "$TMP/config-errado.yml"
espera "--config com portas de outra instalação é recusado" tem "$TMP/saida" "não batem com as desta instalação"
roda -- wings --env "$ENV2" --config "$TMP/config-y.yml"
espera "--config certo: copia e sobe o Wings" bash -c "test $RC -eq 0 && grep -q 'wings.yml up -d' '$LOG' && test \"\$(stat -c %a '$TMP/wings2/config.yml')\" = 600"
falso docker 'printf "projeto=%s %s\n" "${COMPOSE_PROJECT_NAME:-}" "$*" >>"$FAKE_LOG"'"$DOCKER_FALSO"
roda JAMALIA_INSTANCE=outra COMPOSE_PROJECT_NAME=outra -- wings --env "$ENV2" --config "$TMP/config-y.yml"
espera "wings com JAMALIA_INSTANCE e COMPOSE_PROJECT_NAME no terminal: o projeto do Wings é o do .env" \
  bash -c "grep -qE '^projeto=teste-y-wings compose .*wings.yml up -d' '$LOG' && ! grep -qE '^projeto=outra' '$LOG'"
falso docker "$DOCKER_FALSO"

ENV3="$TMP/remota.env"
config_wings teste-r 18142 12024 "$TMP/wings-r" >"$TMP/config-r.yml"
roda -- wings --env "$ENV3" --config "$TMP/config-r.yml"
espera "outra máquina sem alcançar o painel: para e explica" bash -c "test $RC -ne 0 && grep -q 'não alcança o painel em http://teste-r-api:3000' '$TMP/saida'"
espera "outra máquina sem alcançar o painel: nada instalado" bash -c "test ! -e '$ENV3' && ! grep -q compose '$LOG'"
roda FAKE_REMOTO_OK=1 -- wings --env "$ENV3" --config "$TMP/config-r.yml"
espera "outra máquina: instala só o Wings" bash -c "test $RC -eq 0 && grep -q 'wings.yml up -d' '$LOG' && ! grep -q 'docker-compose.yml' '$LOG'"
espera "outra máquina: .env só do Wings, sem senhas do painel" bash -c "grep -qx JAMALIA_SO_WINGS=true '$ENV3' && grep -qx JAMALIA_DB_PASSWORD= '$ENV3' && grep -qx JAMALIA_INSTANCE=teste-r '$ENV3'"
espera "outra máquina: rede criada com as duas labels" tem "$LOG" "docker network create --label io.jamalia.managed=true --label io.jamalia.instance=teste-r teste-r-internal"
espera "outra máquina: grava a marca da instalação na pasta do Wings" grep -qx teste-r "$TMP/wings-r/.jamalia-instalacao"
roda -- desinstalar --env "$ENV3" --apagar-dados --confirmar teste-r
espera "outra máquina: desinstala só o Wings" bash -c "test $RC -eq 0 && grep -q 'wings.yml down' '$LOG' && ! grep -q 'docker-compose.yml' '$LOG' && test ! -e '$ENV3'"
espera "outra máquina: --apagar-dados apaga a pasta do Wings, que tem a marca" test ! -e "$TMP/wings-r"

echo "Desinstalar"
roda -- desinstalar --env "$ENV"
espera "sem confirmação não remove nada" bash -c "test $RC -ne 0 && ! grep -q ' down' '$LOG'"
roda -- desinstalar --env "$ENV" --confirmar teste-y
espera "confirmação com outro prefixo é recusada" tem "$TMP/saida" "não bate com o prefixo 'teste-x'"
roda FAKE_IDS="id1" -- desinstalar --env "$ENV" --confirmar teste-x
espera "desinstala" test "$RC" -eq 0
espera "remove jogos só pelas duas labels" tem "$LOG" "docker ps -a --filter label=io.jamalia.server -q --filter label=io.jamalia.managed=true --filter label=io.jamalia.instance=teste-x"
espera "remove redes e imagens só pelas duas labels" bash -c "grep -q 'docker network ls -q --filter label=io.jamalia.managed=true --filter label=io.jamalia.instance=teste-x' '$LOG' && grep -q 'docker image ls -q --filter label=io.jamalia.managed=true --filter label=io.jamalia.instance=teste-x' '$LOG'"
espera "sem --apagar-dados mantém banco, pasta e .env" bash -c "! grep -q '^docker volume rm' '$LOG' && test -d '$TMP/wings' && test -f '$ENV'"
espera "diz o que ficou guardado" tem "$TMP/saida" "o banco, no volume teste-x-postgres-data"
roda FAKE_IDS="vol1" -- desinstalar --env "$ENV" --apagar-dados --confirmar teste-x
espera "com --apagar-dados remove o volume pelas duas labels" bash -c "grep -q 'docker volume ls -q --filter label=io.jamalia.managed=true --filter label=io.jamalia.instance=teste-x' '$LOG' && grep -q '^docker volume rm vol1' '$LOG'"
espera "com --apagar-dados apaga a pasta do Wings e o .env" bash -c "test ! -e '$TMP/wings' && test ! -e '$ENV'"
espera "a outra instalação ficou intacta" bash -c "test -f '$ENV2' && test -d '$TMP/wings2'"

# Os testes abaixo partem de uma instalação teste-x no ar de novo.
roda -- instalar "${OPCS[@]}"
espera "instala de novo depois de desinstalar com --apagar-dados" test "$RC" -eq 0

echo "Revisor: desinstalar com --pasta-wings de outra pasta"
mkdir -p "$TMP/outra-pasta" && touch "$TMP/outra-pasta/arquivo-de-outro-uso"
roda -- desinstalar --env "$ENV" --apagar-dados --pasta-wings "$TMP/outra-pasta" --confirmar teste-x
espera "desinstalar não apaga uma pasta que não é a desta instalação" test -e "$TMP/outra-pasta/arquivo-de-outro-uso"
espera "desinstalar com --pasta-wings: recusa, explica e não remove nada" \
  bash -c "test $RC -ne 0 && grep -q 'Tire o --pasta-wings' '$TMP/saida' && ! grep -q ' down' '$LOG' && test -f '$ENV' && test -d '$TMP/wings'"

echo "Revisor: descer com JAMALIA_INSTANCE no terminal"
falso docker 'printf "amb=%s %s\n" "${JAMALIA_INSTANCE:-}" "$*" >>"$FAKE_LOG"'"$DOCKER_FALSO"
roda JAMALIA_INSTANCE=outra -- descer --env "$ENV"
espera "descer com JAMALIA_INSTANCE=outra no terminal: o Compose não troca de instalação" \
  bash -c "grep -E '^amb=.* compose .* down' '$LOG' >/dev/null && ! grep -E '^amb=outra compose ' '$LOG' | grep -qvE -- '(-p|--project-name) teste-x'"
falso docker "$DOCKER_FALSO"

echo "Pasta do Wings, jogos antigos e reinstalar"
espera "instalar grava a marca da instalação na pasta do Wings" grep -qx teste-x "$TMP/wings/.jamalia-instalacao"
roda -- instalar --env "$ENV2" --pasta-wings "$TMP/wings"
espera "instalar recusa a pasta do Wings de outra instalação" bash -c "test $RC -ne 0 && grep -q \"é da instalação 'teste-x'\" '$TMP/saida'"
config_wings teste-y 18141 12023 "$TMP/wings" >"$TMP/config-y-x.yml"
sed -i "s|^JAMALIA_WINGS_DIR=.*|JAMALIA_WINGS_DIR=$TMP/wings|" "$ENV2"
roda -- wings --env "$ENV2" --config "$TMP/config-y-x.yml"
espera "wings --config recusa a pasta do Wings de outra instalação" \
  bash -c "test $RC -ne 0 && grep -q \"é da instalação 'teste-x'\" '$TMP/saida' && ! grep -q 'wings.yml up' '$LOG'"
sed -i "s|^JAMALIA_WINGS_DIR=.*|JAMALIA_WINGS_DIR=$TMP/outra-pasta|" "$ENV2"
roda -- desinstalar --env "$ENV2" --apagar-dados --confirmar teste-y
espera "desinstalar --apagar-dados não apaga a pasta do .env sem a marca da instalação" \
  bash -c "test -e '$TMP/outra-pasta/arquivo-de-outro-uso' && grep -q 'Não apaguei $TMP/outra-pasta' '$TMP/saida'"
espera "desinstalar avisa das imagens que ficam" tem "$TMP/saida" "ghcr.io/pelican-eggs/yolks"
roda FAKE_ANTIGOS="velho1 " -- descer --env "$ENV"
espera "descer para também os jogos antigos, achados pela rede de jogos" bash -c "grep -q 'docker ps -a --filter network=teste-x-wings --filter label=io.jamalia.managed=true --filter label=io.jamalia.server' '$LOG' && grep -q '^docker stop velho1' '$LOG'"
espera "descer avisa dos jogos sem a label da instalação" tem "$TMP/saida" "sem a label da instalação"
roda FAKE_ANTIGOS="novo1 teste-x" -- descer --env "$ENV"
espera "jogo com a label da instalação não conta como antigo" nao_tem "$TMP/saida" "sem a label da instalação"
touch "$TMP/wings/config.yml"
roda -- instalar --env "$ENV"
espera "reinstalar com o Wings já ligado sobe o Wings junto" tem "$LOG" "docker-compose.wings.yml up -d"
espera "reinstalar com o Wings já ligado: a dica repete o --env" tem "$TMP/saida" "scripts/jamalia.sh subir --env $ENV"

echo "Revisor rodada 7: subir, descer e desinstalar a partir de outra cópia do repositório"
# Outra cópia com um .env que tem o prefixo e uma senha, e os containers dessa instalação
# foram subidos de outra pasta (FAKE_PASTA). O instalar já para; estes três também têm de parar.
ENVO="$TMP/outra-copia.env"
cp "$RAIZ/.env.example" "$ENVO"
sed -i -e 's/^JAMALIA_INSTANCE=.*/JAMALIA_INSTANCE=teste-o/' -e 's/^JAMALIA_DB_PASSWORD=.*/JAMALIA_DB_PASSWORD=senhaescritaamao123/' \
  -e "s#^JAMALIA_WINGS_DIR=.*#JAMALIA_WINGS_DIR=$TMP/wings-o#" -e 's/^JAMALIA_UID=.*/JAMALIA_UID=1000/' -e 's/^JAMALIA_GID=.*/JAMALIA_GID=1000/' \
  -e 's/^JAMALIA_DOCKER_GID=.*/JAMALIA_DOCKER_GID=999/' "$ENVO"
roda FAKE_IDS="abc123" FAKE_PASTA="/outra/copia" -- descer --env "$ENVO"
espera "descer de outra cópia: para e não desce a instalação dos outros" bash -c "test $RC -ne 0 && ! grep -qE ' down' '$LOG' && ! grep -qE '^docker stop' '$LOG'"
roda FAKE_IDS="abc123" FAKE_PASTA="/outra/copia" -- subir --env "$ENVO"
espera "subir de outra cópia: para e não recria os containers dos outros" bash -c "test $RC -ne 0 && ! grep -qE ' up -d' '$LOG'"
roda FAKE_IDS="abc123" FAKE_PASTA="/outra/copia" -- desinstalar --env "$ENVO" --apagar-dados --confirmar teste-o
espera "desinstalar de outra cópia: para e não remove nada" bash -c "test $RC -ne 0 && ! grep -qE ' down| rm ' '$LOG'"

echo "Revisor rodada 7: pasta que já existia com arquivos do dono"
# O dono aponta --pasta-wings para uma pasta que já tinha coisas dele. A marca da instalação
# não pode transformar essa pasta em "pasta desta instalação" para o --apagar-dados.
ENVP="$TMP/pasta-antiga.env"
mkdir -p "$TMP/pasta-antiga" && touch "$TMP/pasta-antiga/mundo-antigo-do-dono"
roda -- instalar --env "$ENVP" --prefixo teste-p --porta-web 18520 --porta-api 18530 --porta-banco 15540 --porta-wings 18540 --porta-sftp 12522 --pasta-wings "$TMP/pasta-antiga"
roda -- desinstalar --env "$ENVP" --apagar-dados --confirmar teste-p
espera "desinstalar --apagar-dados não apaga o que já existia na pasta antes da instalação" test -e "$TMP/pasta-antiga/mundo-antigo-do-dono"

if grep -q -- '--https' "$SCRIPT"; then
  echo "Revisor rodada 7 (só com o HTTPS, #33): pasta da CA que já existia com arquivos do dono"
  ENVT="$TMP/tls-antiga.env"
  mkdir -p "$TMP/home/teste-t-tls" && touch "$TMP/home/teste-t-tls/arquivo-antigo-do-dono"
  roda -- instalar --env "$ENVT" --prefixo teste-t --porta-web 18560 --porta-api 18561 --porta-banco 15560 --porta-wings 18562 --porta-sftp 12560 --pasta-wings "$TMP/wings-t" --https 192.168.0.10 --porta-https 18563
  roda -- desinstalar --env "$ENVT" --apagar-dados --confirmar teste-t
  espera "desinstalar --apagar-dados não apaga o que já existia na pasta da CA antes da instalação" test -e "$TMP/home/teste-t-tls/arquivo-antigo-do-dono"
fi

echo "Revisor rodada 7: asserção da rodada 6 que saiu do arquivo"
ENVM2="$TMP/mao2.env"
cp "$RAIZ/.env.example" "$ENVM2"
sed -i 's/^JAMALIA_INSTANCE=.*/JAMALIA_INSTANCE=teste-m2/' "$ENVM2"
roda FAKE_IDS="abc123" -- instalar --env "$ENVM2" --pasta-wings "$TMP/wings-m2"
espera ".env feito à mão com prefixo de outra instalação: não grava senha nova" bash -c "grep -q '^JAMALIA_DB_PASSWORD=\$' '$ENVM2'"

echo "Instalação descida não é assumida por outra cópia"
ENVD="$TMP/dona.env"
roda -- instalar --env "$ENVD" --prefixo teste-d --porta-web 18580 --porta-api 18581 --porta-banco 15580 --porta-wings 18582 --porta-sftp 12580 --pasta-wings "$TMP/wings-d"
REGD="$TMP/home/.local/state/jamalia/instalacoes/teste-d"
espera "instalar grava quem é a dona (este .env e esta pasta), só para o dono ler" \
  bash -c "test $RC -eq 0 && grep -qx 'env=$ENVD' '$REGD' && test \"\$(stat -c %a '$REGD')\" = 600 && test \"\$(stat -c %a '$TMP/home/.local/state/jamalia/instalacoes')\" = 700"
roda -- descer --env "$ENVD"
ENVD2="$TMP/copia-da-descida.env"
cp "$RAIZ/.env.example" "$ENVD2"
sed -i -e 's/^JAMALIA_INSTANCE=.*/JAMALIA_INSTANCE=teste-d/' -e 's/^JAMALIA_DB_PASSWORD=.*/JAMALIA_DB_PASSWORD=senhaescritaamao456/' "$ENVD2"
roda FAKE_IDS="" FAKE_VOLUMES="vol-d" -- instalar --env "$ENVD2" --pasta-wings "$TMP/wings-d2"
espera "instalar de outra cópia com a instalação descida: recusa e não sobe nada" \
  bash -c "test $RC -ne 0 && grep -q \"prefixo 'teste-d'\" '$TMP/saida' && ! grep -q ' up -d' '$LOG' && test ! -e '$TMP/wings-d2'"
roda FAKE_IDS="" FAKE_VOLUMES="vol-d" -- subir --env "$ENVD2"
espera "subir de outra cópia com a instalação descida: recusa" bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG' && grep -q 'não é a dona' '$TMP/saida'"
ENVE="$TMP/estado-outra.env"
cp "$ENVD2" "$ENVE"
sed -i "s/^JAMALIA_INSTANCE=.*/JAMALIA_INSTANCE=teste-e/" "$ENVE"
roda FAKE_IDS="abc123" FAKE_PASTA="/outra/copia" -- estado --env "$ENVE"
espera "estado de outra cópia: recusa e não lista a instalação dos outros" \
  bash -c "test $RC -ne 0 && ! grep -qE 'docker-compose(\.wings)?\.yml ps' '$LOG' && ! grep -q 'Servidores de jogo' '$TMP/saida'"
roda FAKE_IDS="" FAKE_VOLUMES="vol-d" -- subir --env "$ENVD"
espera "a dona sobe de novo a instalação descida" bash -c "test $RC -eq 0 && grep -q 'docker-compose.yml up -d' '$LOG'"
roda FAKE_IDS="" FAKE_VOLUMES="vol-d" -- desinstalar --env "$ENVD" --apagar-dados --confirmar teste-d
espera "desinstalar --apagar-dados apaga o registro da dona" bash -c "test $RC -eq 0 && test ! -e '$REGD' && grep -q '^docker volume rm vol-d' '$LOG'"
ENVL="$TMP/sem-registro.env"
cp "$ENVD2" "$ENVL"
sed -i 's/^JAMALIA_INSTANCE=.*/JAMALIA_INSTANCE=teste-l/' "$ENVL"
roda FAKE_IDS="" FAKE_VOLUMES="vol-l" -- instalar --env "$ENVL" --pasta-wings "$TMP/wings-l"
espera "sem registro, só o volume (instalação descida feita antes do registro): outra cópia não assume" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG' && test ! -e '$TMP/home/.local/state/jamalia/instalacoes/teste-l'"
roda FAKE_IDS="" FAKE_VOLUMES="vol-l" -- descer --env "$ENVL"
espera "sem registro, só o volume: descer de outra cópia também recusa" bash -c "test $RC -ne 0 && ! grep -q ' down' '$LOG'"

echo "Pasta do Wings que já existia"
mkdir -p "$TMP/pasta-vazia"
roda -- instalar --env "$TMP/pasta-vazia.env" --prefixo teste-v --porta-web 18590 --porta-api 18591 --porta-banco 15590 --porta-wings 18592 --porta-sftp 12590 --pasta-wings "$TMP/pasta-vazia"
espera "pasta que já existia vazia ganha a marca" grep -qx teste-v "$TMP/pasta-vazia/.jamalia-instalacao"
espera "pasta que já existia com arquivos não ganha a marca" test ! -e "$TMP/pasta-antiga/.jamalia-instalacao"
mkdir -p "$TMP/pasta-cheia" && touch "$TMP/pasta-cheia/.arquivo-escondido-do-dono"
roda -- instalar --env "$TMP/pasta-cheia.env" --prefixo teste-c --porta-web 18595 --porta-api 18596 --porta-banco 15595 --porta-wings 18597 --porta-sftp 12595 --pasta-wings "$TMP/pasta-cheia"
espera "pasta só com arquivo escondido também conta como cheia: sem marca, e o instalar avisa" \
  bash -c "test $RC -eq 0 && test ! -e '$TMP/pasta-cheia/.jamalia-instalacao' && grep -q 'já existia com arquivos' '$TMP/saida'"

echo "Wings: só a cópia dona, e pasta que já existia"
ENVW="$TMP/so-wings.env"
config_wings teste-w 18600 12600 "$TMP/wings-w" >"$TMP/config-w.yml"
roda FAKE_REMOTO_OK=1 -- wings --env "$ENVW" --config "$TMP/config-w.yml"
REGW="$TMP/home/.local/state/jamalia/instalacoes/teste-w"
espera "só o Wings: grava quem é a dona, como o instalar" bash -c "test $RC -eq 0 && grep -qx 'env=$ENVW' '$REGW'"
roda -- subir --env "$ENVW"
espera "só o Wings: a dona sobe (o .env sem senha do banco vale aqui)" \
  bash -c "test $RC -eq 0 && grep -q 'wings.yml up -d' '$LOG' && ! grep -q 'docker-compose.yml' '$LOG'"
ENVW2="$TMP/so-wings-copia.env"
cp "$ENVW" "$ENVW2"
roda -- descer --env "$ENVW2"
espera "só o Wings: descer com o .env copiado para outra cópia recusa" \
  bash -c "test $RC -ne 0 && ! grep -q 'wings.yml down' '$LOG' && grep -q 'não é a dona' '$TMP/saida'"
roda -- wings --env "$ENVW2" --config "$TMP/config-w.yml"
espera "wings de outra cópia recusa e não sobe nada" bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG' && grep -q 'não é a dona' '$TMP/saida'"
roda -- descer --env "$ENVW"
espera "só o Wings: a dona desce" bash -c "test $RC -eq 0 && grep -q 'wings.yml down' '$LOG'"
mkdir -p "$TMP/pasta-q" && touch "$TMP/pasta-q/mundo-antigo"
config_wings teste-q 18605 12605 "$TMP/pasta-q" >"$TMP/config-q.yml"
roda FAKE_REMOTO_OK=1 -- wings --env "$TMP/q.env" --config "$TMP/config-q.yml"
espera "só o Wings numa pasta que já existia com arquivos: sem marca, e avisa" \
  bash -c "test $RC -eq 0 && test ! -e '$TMP/pasta-q/.jamalia-instalacao' && test -e '$TMP/pasta-q/mundo-antigo' && grep -q 'já existia com arquivos' '$TMP/saida'"
ENVP="$TMP/pasta-p.env"
mkdir -p "$TMP/pasta-p" && touch "$TMP/pasta-p/mundo-antigo"
roda -- instalar --env "$ENVP" --prefixo teste-p --porta-web 18610 --porta-api 18611 --porta-banco 15610 --porta-wings 18612 --porta-sftp 12610 --pasta-wings "$TMP/pasta-p"
config_wings teste-p 18612 12610 "$TMP/pasta-p" >"$TMP/config-p.yml"
roda -- wings --env "$ENVP" --config "$TMP/config-p.yml"
espera "wings --config depois do instalar não marca a pasta que já existia com arquivos" \
  bash -c "test $RC -eq 0 && test -e '$TMP/pasta-p/config.yml' && test ! -e '$TMP/pasta-p/.jamalia-instalacao'"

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

echo "Revisor rodada 8: subir, descer, estado e desinstalar sem o registro da dona"
ENVS="$TMP/r8s.env"
REGS="$TMP/home/.local/state/jamalia/instalacoes/teste-s"
roda -- instalar --env "$ENVS" --prefixo teste-s --porta-web 18610 --porta-api 18611 --porta-banco 15610 --porta-wings 18612 --porta-sftp 12610 --pasta-wings "$TMP/wings-s"
# Outra cópia com uma cópia do .env de verdade, e a instalação é de antes do registro.
ENVSC="$TMP/r8s-copia.env"
cp "$ENVS" "$ENVSC"
rm -f "$REGS"
# Item 1: a instalação foi descida com um jogo. Sobrou o container parado do jogo, que não tem
# a pasta de origem (não vem do Compose), e o volume do banco.
SOBRA=(FAKE_IDS=jogo-s FAKE_PASTA= FAKE_VOLUMES=vol-s)
roda "${SOBRA[@]}" -- estado --env "$ENVSC"
espera "item 1: estado de outra cópia, só com o jogo parado: recusa, explica e não lista nada" \
  bash -c "test $RC -ne 0 && ! grep -qE 'docker-compose(\.wings)?\.yml ps' '$LOG' && ! grep -q 'Servidores de jogo' '$TMP/saida' && grep -q 'Não dá para saber de que pasta' '$TMP/saida'"
roda "${SOBRA[@]}" -- subir --env "$ENVSC"
espera "item 1: subir de outra cópia, só com o jogo parado: recusa e não sobe nada" bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG'"
roda "${SOBRA[@]}" -- descer --env "$ENVSC"
espera "item 1: descer de outra cópia, só com o jogo parado: recusa e não para nada" \
  bash -c "test $RC -ne 0 && ! grep -q ' down' '$LOG' && ! grep -q '^docker stop' '$LOG'"
roda "${SOBRA[@]}" -- desinstalar --env "$ENVSC" --apagar-dados --confirmar teste-s
espera "item 1: desinstalar de outra cópia, só com o jogo parado: recusa e não remove o volume do banco" \
  bash -c "test $RC -ne 0 && ! grep -qE ' down| rm ' '$LOG' && test -f '$ENVSC'"
espera "item 1: nenhuma dessas recusas grava registro" test ! -e "$REGS"
# Item 2: instalação de antes do registro, no ar, subida desta pasta e sem jogo.
roda FAKE_IDS=api-s FAKE_PASTA="$RAIZ" -- descer --env "$ENVS"
espera "item 2: a dona desce a instalação de antes do registro e grava a dona" \
  bash -c "test $RC -eq 0 && grep -q 'docker-compose.yml down' '$LOG' && grep -qx 'env=$ENVS' '$REGS'"
roda FAKE_IDS= FAKE_VOLUMES=vol-s -- estado --env "$ENVS"
espera "item 2: com a instalação descida, a dona ainda vê o estado" bash -c "test $RC -eq 0 && grep -q 'docker-compose.yml ps' '$LOG'"
roda FAKE_IDS= FAKE_VOLUMES=vol-s -- subir --env "$ENVS"
espera "item 2: com a instalação descida, a dona ainda sobe" bash -c "test $RC -eq 0 && grep -q 'docker-compose.yml up -d' '$LOG'"
roda FAKE_IDS= FAKE_VOLUMES=vol-s -- subir --env "$ENVSC"
espera "item 2: depois do registro, a cópia do .env em outro arquivo continua recusada" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG' && grep -q 'não é a dona' '$TMP/saida'"

echo "Revisor rodada 8: Wings sem o registro da dona"
ENVT="$TMP/r8t.env"
REGT="$TMP/home/.local/state/jamalia/instalacoes/teste-t"
roda -- instalar --env "$ENVT" --prefixo teste-t --porta-web 18620 --porta-api 18621 --porta-banco 15620 --porta-wings 18622 --porta-sftp 12620 --pasta-wings "$TMP/wings-t"
config_wings teste-t 18622 12620 "$TMP/wings-t" >"$TMP/config-r8t.yml"
ENVTC="$TMP/r8t-copia.env"
cp "$ENVT" "$ENVTC"
rm -f "$REGT"
roda FAKE_IDS=jogo-t FAKE_PASTA= FAKE_VOLUMES=vol-t -- wings --env "$ENVTC" --config "$TMP/config-r8t.yml"
espera "item 1: wings de outra cópia, só com o jogo parado e o banco: recusa, explica e não sobe nada" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG' && test ! -e '$TMP/wings-t/config.yml' && grep -q 'Não dá para saber de que pasta' '$TMP/saida'"
ENVU="$TMP/r8u.env"
REGU="$TMP/home/.local/state/jamalia/instalacoes/teste-u"
config_wings teste-u 18625 12625 "$TMP/wings-u" >"$TMP/config-r8u.yml"
roda FAKE_REMOTO_OK=1 -- wings --env "$ENVU" --config "$TMP/config-r8u.yml"
ENVUC="$TMP/r8u-copia.env"
cp "$ENVU" "$ENVUC"
rm -f "$REGU"
roda FAKE_IDS=jogo-u FAKE_PASTA= -- subir --env "$ENVUC"
espera "item 1, só o Wings: subir de outra cópia, só com o jogo parado: recusa e não sobe nada" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG' && grep -q 'Não dá para saber de que pasta' '$TMP/saida'"
espera "item 1, só o Wings: a recusa mostra o comando do Wings para provar a pasta" \
  tem "$TMP/saida" "docker compose -p teste-u-wings --env-file $ENVUC -f docker-compose.wings.yml up -d"
roda FAKE_IDS=jogo-u FAKE_PASTA= -- descer --env "$ENVUC"
espera "item 1, só o Wings: descer de outra cópia, só com o jogo parado: recusa e não para nada" \
  bash -c "test $RC -ne 0 && ! grep -q ' down' '$LOG' && ! grep -q '^docker stop' '$LOG' && test ! -e '$REGU'"
roda FAKE_IDS=wings-u FAKE_PASTA="$RAIZ" -- descer --env "$ENVU"
espera "item 2, só o Wings: a dona desce o Wings de antes do registro e grava a dona" \
  bash -c "test $RC -eq 0 && grep -q 'wings.yml down' '$LOG' && grep -qx 'env=$ENVU' '$REGU'"
roda FAKE_IDS=jogo-u FAKE_PASTA= -- subir --env "$ENVU"
espera "item 2, só o Wings: com o Wings descido e o jogo parado, a dona ainda sobe" \
  bash -c "test $RC -eq 0 && grep -q 'wings.yml up -d' '$LOG'"
roda FAKE_IDS=jogo-u FAKE_PASTA= -- subir --env "$ENVUC"
espera "item 2, só o Wings: depois do registro, a cópia do .env continua recusada" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG' && grep -q 'não é a dona' '$TMP/saida'"
echo "Revisor rodada 9: mesma pasta, outro .env com o mesmo prefixo"
ENVV="$TMP/r9.env"
REGV="$TMP/home/.local/state/jamalia/instalacoes/teste-r9a"
roda -- instalar --env "$ENVV" --prefixo teste-r9a --porta-web 18700 --porta-api 18701 --porta-banco 15700 --porta-wings 18702 --porta-sftp 12700 --pasta-wings "$TMP/wings-v"
espera "instala a dona do teste-r9a" test "$RC" -eq 0
# Outro arquivo na mesma pasta, com o mesmo prefixo e chaves diferentes; a instalação é de antes
# do registro e o painel está ligado, subido desta pasta com o .env original.
ENVW="$TMP/r9-outro.env"
sed -E 's/^(JAMALIA_(DB_PASSWORD|SETUP_TOKEN|SECRET_KEY))=.*/\1=outra-chave/' "$ENVV" >"$ENVW"
rm -f "$REGV"
PAINEL=(FAKE_IDS="api-v" FAKE_PASTA="$RAIZ" FAKE_VOLUMES="vol-v" FAKE_ENVFILE="$ENVV")
roda "${PAINEL[@]}" -- verificar --env "$ENVW"
espera "outro .env na mesma pasta: o verificar recusa" bash -c "test $RC -ne 0 && grep -q \"O prefixo 'teste-r9a' do $ENVW já é de outra instalação\" '$TMP/saida'"
espera "outro .env na mesma pasta: o verificar não grava registro" test ! -e "$REGV"
roda "${PAINEL[@]}" -- instalar --env "$ENVW"
espera "outro .env na mesma pasta: o instalar não sobe nada nem grava registro" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG' && test ! -e '$REGV'"
roda "${PAINEL[@]}" -- verificar --env "$ENVV"
espera "o .env original continua passando no verificar" test "$RC" -eq 0
VOLTA="$PWD"
cd "$TMP"
roda "${PAINEL[@]}" -- verificar --env r9-outro.env
cd "$VOLTA"
espera "outro .env por caminho relativo: recusado" test "$RC" -ne 0
ln -s r9-outro.env "$TMP/r9-link-outro.env"
roda "${PAINEL[@]}" -- verificar --env "$TMP/r9-link-outro.env"
espera "link para o outro .env: recusado" test "$RC" -ne 0
cp "$ENVV" "$TMP/r9-copia.env"
roda "${PAINEL[@]}" -- verificar --env "$TMP/r9-copia.env"
espera "cópia exata do .env original com outro nome: recusada" test "$RC" -ne 0
ln "$ENVV" "$TMP/r9-hard.env"
roda "${PAINEL[@]}" -- verificar --env "$TMP/r9-hard.env"
espera "link físico (hardlink) com outro nome: recusado" test "$RC" -ne 0
ln -s r9.env "$TMP/r9-link.env"
roda "${PAINEL[@]}" -- verificar --env "$TMP/r9-link.env"
espera "link para o próprio .env original: é o mesmo arquivo e passa" test "$RC" -eq 0
mkdir -p "$TMP/sub"
roda FAKE_IDS="api-v" FAKE_PASTA="$RAIZ" FAKE_ENVFILE="$TMP/sub/../r9.env" -- verificar --env "$TMP/./r9.env"
espera "o mesmo .env escrito de outro jeito (./ e ..) passa" test "$RC" -eq 0
roda FAKE_IDS="api-v" FAKE_PASTA="$RAIZ" FAKE_ENVFILE="$TMP/sub/../r9-outro.env" -- verificar --env "$ENVV"
espera "o painel subido com o outro .env (escrito com ..): o original não assume" test "$RC" -ne 0
roda FAKE_IDS="api-v" FAKE_PASTA="$RAIZ" FAKE_ENVFILE="" -- verificar --env "$ENVW"
espera "painel subido sem --env-file: origem incerta, recusado" \
  bash -c "test $RC -ne 0 && grep -q 'nem com que .env ela foi subida' '$TMP/saida'"
roda FAKE_IDS="api-v" FAKE_PASTA="$RAIZ" FAKE_ENVFILE="" -- instalar --env "$ENVV"
espera "painel subido sem --env-file: nem o original adivinha (não sobe nem grava registro)" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG' && test ! -e '$REGV'"
roda FAKE_IDS="api-v" FAKE_PASTA="$RAIZ" FAKE_ENVFILE="$ENVV,$ENVW" -- verificar --env "$ENVW"
espera "painel subido com vários .env: recusado" test "$RC" -ne 0
roda FAKE_IDS="api-v" FAKE_PASTA="$(printf '%s\n%s' "$RAIZ" "$RAIZ")" FAKE_ENVFILE="$ENVV" -- verificar --env "$ENVV"
espera "vários containers do painel com o .env original: passa" test "$RC" -eq 0
ln -s "$RAIZ" "$TMP/repo-link"
roda FAKE_IDS="api-v" FAKE_PASTA="$TMP/repo-link" FAKE_ENVFILE="$ENVV" -- verificar --env "$ENVV"
espera "painel subido por um link para esta mesma pasta: passa" test "$RC" -eq 0
roda FAKE_IDS="api-v" FAKE_PASTA="$TMP/repo-link" FAKE_ENVFILE="$ENVV" -- verificar --env "$ENVW"
espera "link para esta pasta com o outro .env: recusado" test "$RC" -ne 0
roda "${PAINEL[@]}" XDG_STATE_HOME="$TMP/outro-estado" -- instalar --env "$ENVW"
espera "outro lugar para o registro (XDG_STATE_HOME) não ajuda o outro .env" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG' && test ! -e '$TMP/outro-estado/jamalia/instalacoes/teste-r9a'"
roda "${PAINEL[@]}" -- instalar --env "$ENVV"
espera "o original instala de novo e grava a si mesmo como dona" \
  bash -c "test $RC -eq 0 && grep -qx 'env=$ENVV' '$REGV'"
roda "${PAINEL[@]}" -- instalar --env "$TMP/r9-link.env"
espera "com registro: o link para o próprio .env continua sendo a dona" \
  bash -c "test $RC -eq 0 && grep -qx 'env=$ENVV' '$REGV'"
roda "${PAINEL[@]}" -- instalar --env "$TMP/r9-link.env" --porta-web 18709
espera "instalar por link mudando uma porta: grava no .env original, o link continua link e a dona não muda" \
  bash -c "test $RC -eq 0 && test -L '$TMP/r9-link.env' && grep -qx JAMALIA_WEB_PORT=18709 '$ENVV' && grep -qx 'env=$ENVV' '$REGV'"
roda "${PAINEL[@]}" -- instalar --env "$ENVW"
espera "com registro: o outro .env continua recusado" bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG'"
roda FAKE_IDS="api-v" FAKE_PASTA="$RAIZ" FAKE_ENVFILE="$ENVW" -- verificar --env "$ENVV"
espera "com registro, mas o painel recriado à mão com o outro .env: a dona é avisada e nada é feito" test "$RC" -ne 0
roda FAKE_IDS="api-v" FAKE_PASTA="$RAIZ" FAKE_ENVFILE="$ENVW" -- verificar --env "$ENVW"
espera "com registro, mas o painel recriado à mão com o outro .env: o outro .env também não assume" test "$RC" -ne 0

echo "Revisor rodada 9: estado, descer, subir e desinstalar com outro .env na mesma pasta"
ENVX="$TMP/r9w.env"
REGW="$TMP/home/.local/state/jamalia/instalacoes/teste-r9b"
roda -- instalar --env "$ENVX" --prefixo teste-r9b --porta-web 18710 --porta-api 18711 --porta-banco 15710 --porta-wings 18712 --porta-sftp 12710 --pasta-wings "$TMP/wings-r9b"
espera "instala a dona do teste-r9b" test "$RC" -eq 0
# Mesmo prefixo, mesma pasta, chaves diferentes; instalação de antes do registro, com o painel
# no ar subido desta pasta com o .env original.
ENVY="$TMP/r9w-outro.env"
sed -E 's/^(JAMALIA_(DB_PASSWORD|SETUP_TOKEN|SECRET_KEY))=.*/\1=outra-chave/' "$ENVX" >"$ENVY"
rm -f "$REGW"
PAINELW=(FAKE_IDS="api-w" FAKE_PASTA="$RAIZ" FAKE_VOLUMES="vol-w" FAKE_ENVFILE="$ENVX")
roda "${PAINELW[@]}" -- estado --env "$ENVY"
espera "outro .env na mesma pasta: estado recusa e não lista nada" \
  bash -c "test $RC -ne 0 && ! grep -qE 'docker-compose(\.wings)?\.yml ps' '$LOG' && grep -q 'não é a dona' '$TMP/saida'"
roda "${PAINELW[@]}" -- subir --env "$ENVY"
espera "outro .env na mesma pasta: subir recusa e não sobe nada" bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG'"
roda "${PAINELW[@]}" -- descer --env "$ENVY"
espera "outro .env na mesma pasta: descer recusa e não para nada" \
  bash -c "test $RC -ne 0 && ! grep -q ' down' '$LOG' && ! grep -q '^docker stop' '$LOG'"
roda "${PAINELW[@]}" -- desinstalar --env "$ENVY" --apagar-dados --confirmar teste-r9b
espera "outro .env na mesma pasta: desinstalar --apagar-dados recusa e não remove o volume do banco" \
  bash -c "test $RC -ne 0 && ! grep -qE ' down| rm ' '$LOG' && test -f '$ENVY' && test -f '$ENVX'"
espera "outro .env na mesma pasta: nenhuma recusa grava o arquivo errado como dona" test ! -e "$REGW"
roda FAKE_IDS="api-w" FAKE_PASTA="$RAIZ" FAKE_ENVFILE="" -- estado --env "$ENVX"
espera "painel subido sem --env-file: estado recusa até com o original e não grava registro" \
  bash -c "test $RC -ne 0 && grep -q 'nem com que .env ela foi subida' '$TMP/saida' && test ! -e '$REGW'"
roda "${PAINELW[@]}" -- estado --env "$ENVX"
espera "o original: estado funciona e grava a si mesmo como dona" \
  bash -c "test $RC -eq 0 && grep -q 'docker-compose.yml ps' '$LOG' && grep -qx 'env=$ENVX' '$REGW'"
roda "${PAINELW[@]}" -- estado --env "$ENVY"
espera "depois do registro, o outro .env continua recusado no estado" bash -c "test $RC -ne 0 && ! grep -q 'docker-compose.yml ps' '$LOG'"
roda "${PAINELW[@]}" -- descer --env "$ENVX"
espera "o original: descer funciona" bash -c "test $RC -eq 0 && grep -q 'docker-compose.yml down' '$LOG'"
DESCIDA=(FAKE_IDS= FAKE_PASTA= FAKE_VOLUMES=vol-w)
roda "${DESCIDA[@]}" -- subir --env "$ENVY"
espera "instalação descida: o outro .env não sobe" bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG'"
roda "${DESCIDA[@]}" -- subir --env "$ENVX"
espera "o original: subir funciona com a instalação descida" bash -c "test $RC -eq 0 && grep -q 'docker-compose.yml up -d' '$LOG'"
roda "${DESCIDA[@]}" -- desinstalar --env "$ENVY" --apagar-dados --confirmar teste-r9b
espera "instalação descida: o outro .env não desinstala nem remove o volume" \
  bash -c "test $RC -ne 0 && ! grep -qE ' down| rm ' '$LOG' && test -f '$ENVX'"
roda "${PAINELW[@]}" -- desinstalar --env "$ENVX" --apagar-dados --confirmar teste-r9b
espera "o original: desinstalar --apagar-dados remove o volume do banco, o .env e o registro" \
  bash -c "test $RC -eq 0 && grep -q 'volume rm vol-w' '$LOG' && test ! -e '$ENVX' && test ! -e '$REGW'"
ENVZ="$TMP/r9z.env"
roda -- instalar --env "$ENVZ" --prefixo teste-r9c --porta-web 18720 --porta-api 18721 --porta-banco 15720 --porta-wings 18722 --porta-sftp 12720 --pasta-wings "$TMP/wings-r9c"
ln -s r9z.env "$TMP/r9z-link.env"
roda FAKE_IDS="api-z" FAKE_PASTA="$RAIZ" FAKE_VOLUMES="vol-z" FAKE_ENVFILE="$ENVZ" -- desinstalar --env "$TMP/r9z-link.env" --apagar-dados --confirmar teste-r9c
espera "desinstalar --apagar-dados por um link para o .env: apaga o link e o .env real, com as senhas" \
  bash -c "test $RC -eq 0 && test ! -e '$TMP/r9z-link.env' && test ! -L '$TMP/r9z-link.env' && test ! -e '$ENVZ'"

echo "Revisor rodada 9: Wings com outro .env na mesma pasta"
ENVD="$TMP/r9d.env"
REGD="$TMP/home/.local/state/jamalia/instalacoes/teste-r9d"
roda -- instalar --env "$ENVD" --prefixo teste-r9d --porta-web 18730 --porta-api 18731 --porta-banco 15730 --porta-wings 18732 --porta-sftp 12730 --pasta-wings "$TMP/wings-r9d"
espera "instala a dona do teste-r9d" test "$RC" -eq 0
config_wings teste-r9d 18732 12730 "$TMP/wings-r9d" >"$TMP/config-r9d.yml"
ENVDO="$TMP/r9d-outro.env"
sed -E 's/^(JAMALIA_(DB_PASSWORD|SETUP_TOKEN|SECRET_KEY))=.*/\1=outra-chave/' "$ENVD" >"$ENVDO"
rm -f "$REGD"
PAINELD=(FAKE_IDS="api-d" FAKE_PASTA="$RAIZ" FAKE_VOLUMES="vol-d" FAKE_ENVFILE="$ENVD")
roda "${PAINELD[@]}" -- wings --env "$ENVDO" --config "$TMP/config-r9d.yml"
espera "wings com outro .env na mesma pasta: recusa, não sobe nada, não grava config.yml nem registro" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG' && test ! -e '$TMP/wings-r9d/config.yml' && test ! -e '$REGD' && grep -q 'não é a dona' '$TMP/saida'"
roda "${PAINELD[@]}" -- wings --env "$ENVD" --config "$TMP/config-r9d.yml"
espera "wings com o .env original: sobe o Wings e grava a dona" \
  bash -c "test $RC -eq 0 && grep -q 'wings.yml up -d' '$LOG' && grep -qx 'env=$ENVD' '$REGD'"
roda "${PAINELD[@]}" -- wings --env "$ENVDO" --config "$TMP/config-r9d.yml"
espera "wings com outro .env, depois do registro: continua recusado" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG' && grep -q 'não é a dona' '$TMP/saida'"

ENVE="$TMP/r9e.env"
REGE="$TMP/home/.local/state/jamalia/instalacoes/teste-r9e"
config_wings teste-r9e 18735 12735 "$TMP/wings-r9e" >"$TMP/config-r9e.yml"
roda FAKE_REMOTO_OK=1 -- wings --env "$ENVE" --config "$TMP/config-r9e.yml"
espera "só o Wings: instala a dona do teste-r9e" bash -c "test $RC -eq 0 && grep -qx 'env=$ENVE' '$REGE'"
# Cópia exata com outro nome, na mesma pasta; a instalação é de antes do registro e o Wings está
# ligado, subido desta pasta com o .env original.
ENVEO="$TMP/r9e-outro.env"
cp "$ENVE" "$ENVEO"
rm -f "$REGE"
WINGSE=(FAKE_IDS="wings-e" FAKE_PASTA="$RAIZ" FAKE_ENVFILE="$ENVE")
roda "${WINGSE[@]}" -- estado --env "$ENVEO"
espera "só o Wings: estado com outro .env na mesma pasta recusa e não grava registro" \
  bash -c "test $RC -ne 0 && test ! -e '$REGE' && grep -q 'não é a dona' '$TMP/saida'"
roda "${WINGSE[@]}" -- subir --env "$ENVEO"
espera "só o Wings: subir com outro .env recusa e não sobe nada" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG' && test ! -e '$REGE'"
roda "${WINGSE[@]}" -- descer --env "$ENVEO"
espera "só o Wings: descer com outro .env recusa e não para nada" \
  bash -c "test $RC -ne 0 && ! grep -q ' down' '$LOG' && ! grep -q '^docker stop' '$LOG' && test ! -e '$REGE'"
roda "${WINGSE[@]}" -- wings --env "$ENVEO" --config "$TMP/config-r9e.yml"
espera "só o Wings: wings com outro .env recusa e não sobe nada" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG' && test ! -e '$REGE'"
roda "${WINGSE[@]}" -- desinstalar --env "$ENVEO" --apagar-dados --confirmar teste-r9e
espera "só o Wings: desinstalar --apagar-dados com outro .env recusa e não apaga nada" \
  bash -c "test $RC -ne 0 && ! grep -q ' down' '$LOG' && test -d '$TMP/wings-r9e' && test -f '$ENVE' && test ! -e '$REGE'"
roda "${WINGSE[@]}" FAKE_REMOTO_OK=1 -- wings --env "$TMP/r9e-novo.env" --config "$TMP/config-r9e.yml"
espera "só o Wings: config.yml com um .env novo na mesma pasta recusa e não cria o .env" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG' && test ! -e '$TMP/r9e-novo.env' && test ! -e '$REGE'"
roda "${WINGSE[@]}" -- estado --env "$ENVE"
espera "só o Wings: o .env original continua dono e grava o registro" \
  bash -c "test $RC -eq 0 && grep -qx 'env=$ENVE' '$REGE'"
ln -s "$ENVE" "$TMP/r9e-link.env"
ln -s "$ENVEO" "$TMP/r9e-link-outro.env"
roda "${WINGSE[@]}" -- estado --env "$TMP/r9e-link.env"
espera "só o Wings: link para o .env original vale" test "$RC" -eq 0
roda "${WINGSE[@]}" -- estado --env "$TMP/r9e-link-outro.env"
espera "só o Wings: link para o outro .env é recusado" bash -c "test $RC -ne 0 && grep -q 'não é a dona' '$TMP/saida'"
roda "${WINGSE[@]}" -- descer --env "$ENVE"
espera "só o Wings: o original desce" bash -c "test $RC -eq 0 && grep -q 'wings.yml down' '$LOG'"
roda FAKE_IDS= FAKE_PASTA= -- subir --env "$ENVE"
espera "só o Wings: o original sobe de novo" bash -c "test $RC -eq 0 && grep -q 'wings.yml up -d' '$LOG'"
roda FAKE_IDS= FAKE_PASTA= -- subir --env "$ENVEO"
espera "só o Wings: com o Wings descido, o outro .env continua recusado" \
  bash -c "test $RC -ne 0 && ! grep -q ' up -d' '$LOG'"
roda "${WINGSE[@]}" -- desinstalar --env "$ENVE" --apagar-dados --confirmar teste-r9e
espera "só o Wings: o original desinstala com --apagar-dados" \
  bash -c "test $RC -eq 0 && test ! -e '$TMP/wings-r9e' && test ! -e '$ENVE' && test ! -e '$REGE'"

echo "Regras gerais"
espera "o script não chama prune" bash -c "! grep -qE 'docker[^#]*prune' '$SCRIPT'"
espera "em nenhum teste rodou sudo, prune ou docker system" test ! -e "$TMP/proibido"

if ((falhas)); then
  echo "$falhas teste(s) falharam."
  exit 1
fi
echo "Todos os testes do script de instalação passaram."
