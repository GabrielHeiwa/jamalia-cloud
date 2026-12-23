#!/usr/bin/env bash
# Jamalia Cloud: confere a máquina e instala o sistema numa máquina Linux com Docker e
# Docker Compose. Passo a passo no README.
#
# Regras deste script:
# - só mexe no que o Jamalia criou: prefixo da instalação e as labels io.jamalia.managed=true
#   e io.jamalia.instance=<prefixo>, sempre as duas juntas; nunca faz prune geral;
# - não configura roteador nem firewall;
# - não usa sudo: quando falta algo que pede sudo, para e mostra o comando para o dono rodar;
# - nunca mostra senhas nem chaves: elas ficam só no .env, legível apenas pelo seu usuário.
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$RAIZ/.env"
MEMINFO="${JAMALIA_MEMINFO:-/proc/meminfo}"
DOCKER_SOCK="${JAMALIA_DOCKER_SOCK:-/var/run/docker.sock}"
MIN_MEM_MB="${JAMALIA_MIN_MEM_MB:-3072}"
MIN_DISK_MB="${JAMALIA_MIN_DISK_MB:-10240}"
ESPERA_API_S="${JAMALIA_ESPERA_API_S:-180}"

# O Compose dá preferência às variáveis do terminal sobre o --env-file. As JAMALIA_* e COMPOSE_*
# exportadas no terminal deixam de ir para os comandos filhos: um JAMALIA_INSTANCE esquecido no
# terminal não faz o docker compose cair em outra instalação. Vale só o .env.
for v in $(compgen -e); do
  [[ "$v" != JAMALIA_* && "$v" != COMPOSE_* ]] || export -n "${v?}"
done
unset v

PORTAS=(JAMALIA_WEB_PORT JAMALIA_API_PORT JAMALIA_DB_PORT JAMALIA_WINGS_PORT JAMALIA_WINGS_SFTP_PORT)
declare -A PADRAO=([JAMALIA_INSTANCE]=jamalia [JAMALIA_WEB_PORT]=8120 [JAMALIA_API_PORT]=8130
  [JAMALIA_DB_PORT]=5440 [JAMALIA_WINGS_PORT]=8140 [JAMALIA_WINGS_SFTP_PORT]=2022)
declare -A OPCAO_DA_PORTA=([JAMALIA_WEB_PORT]=--porta-web [JAMALIA_API_PORT]=--porta-api
  [JAMALIA_DB_PORT]=--porta-banco [JAMALIA_WINGS_PORT]=--porta-wings [JAMALIA_WINGS_SFTP_PORT]=--porta-sftp)
declare -A NOME_DA_PORTA=([JAMALIA_WEB_PORT]=painel [JAMALIA_API_PORT]=API [JAMALIA_DB_PORT]=banco
  [JAMALIA_WINGS_PORT]=Wings [JAMALIA_WINGS_SFTP_PORT]="SFTP do Wings")
declare -A OPC=()
NOSSA=nao

uso() {
  cat <<'EOF'
Uso: scripts/jamalia.sh <comando> [opções]

Comandos
  verificar     confere Docker, Compose, memória, disco e portas, sem instalar nada
  instalar      confere a máquina, gera o .env com senhas novas e sobe banco, API e painel

Opções
  --env ARQUIVO        .env desta instalação (padrão: .env na raiz do repositório)
  --prefixo NOME       prefixo da instalação (padrão: jamalia; só na primeira instalação)
  --porta-web N  --porta-api N  --porta-banco N  --porta-wings N  --porta-sftp N
  --pasta-wings DIR    pasta dos dados do Wings (padrão: ~/<prefixo>-wings)

O instalar grava a dona do prefixo (esta pasta do repositório e este .env) em
~/.local/state/jamalia/instalacoes/<prefixo>. Outra cópia não instala com o mesmo prefixo.
EOF
}

msg() { printf '%s\n' "$*"; }
erro() {
  printf 'ERRO: %s\n' "$*" >&2
  exit 1
}

# --- .env: lê e grava sem nunca mostrar os valores ------------------------------------------

env_get() {
  [[ -f "$ENV_FILE" ]] || return 0
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1
}

env_set() {
  local tmp alvo
  # Grava no arquivo real: um --env que é link para o .env continua link, e não vira uma cópia.
  alvo="$(readlink -f -- "$ENV_FILE" 2>/dev/null)" || alvo="$ENV_FILE"
  tmp="$(mktemp "$alvo.XXXXXX")"
  # O valor vai por variável de ambiente, não por argumento: não aparece na lista de processos.
  K="$1" V="$2" awk 'index($0, ENVIRON["K"] "=") == 1 { if (!feito) print ENVIRON["K"] "=" ENVIRON["V"]; feito = 1; next }
    { print } END { if (!feito) print ENVIRON["K"] "=" ENVIRON["V"] }' "$ENV_FILE" >"$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$alvo"
}

# Valor de uma configuração: opção da linha de comando, depois .env, depois o padrão.
cfg() {
  local v="${OPC[$1]:-}"
  [[ -n "$v" ]] || v="$(env_get "$1")"
  [[ -n "$v" ]] || v="${PADRAO[$1]:-}"
  printf '%s' "$v"
}

instancia() { cfg JAMALIA_INSTANCE; }

pasta_wings() {
  local v
  v="$(cfg JAMALIA_WINGS_DIR)"
  printf '%s' "${v:-$HOME/$(instancia)-wings}"
}

segredo() { head -c "$1" /dev/urandom | od -An -vtx1 | tr -d ' \n'; }

# --- Docker: tudo filtrado pelas duas labels desta instalação -------------------------------

# O projeto do Compose é sempre o prefixo do .env (as variáveis do terminal já não chegam ao Docker).
compose() { COMPOSE_PROJECT_NAME="$(instancia)" docker compose --project-directory "$RAIZ" --env-file "$ENV_FILE" -f "$RAIZ/docker-compose.yml" "$@"; }

# Filtro das duas labels juntas: io.jamalia.managed=true e io.jamalia.instance=<prefixo>.
filtro() { printf -- '--filter\nlabel=io.jamalia.managed=true\n--filter\nlabel=io.jamalia.instance=%s\n' "$(instancia)"; }

# Lista ids de um tipo (ps -a, volume ls, network ls, image ls) com o filtro das duas labels.
ids_do_jamalia() {
  local f=()
  mapfile -t f < <(filtro)
  docker "$@" -q "${f[@]}"
}

# Registro da dona de cada prefixo: o .env e a pasta do repositório que instalaram. Fica fora do
# repositório e dos containers, então vale mesmo com a instalação descida (sem containers).
REGISTROS="${XDG_STATE_HOME:-$HOME/.local/state}/jamalia/instalacoes"
registro() { printf '%s/%s' "$REGISTROS" "$(instancia)"; }
# Caminho real de um arquivo ou pasta: sem "./", "..", nem links. Um link para o mesmo arquivo
# conta como o mesmo arquivo; outro nome, uma cópia ou um link para outro arquivo, não.
canonico() { readlink -f -- "$1" 2>/dev/null || true; }
esta_copia() { printf 'env=%s\nraiz=%s\n' "$(canonico "$ENV_FILE")" "$(canonico "$RAIZ")"; }
gravar_registro() {
  (umask 077 && mkdir -p "$REGISTROS" && esta_copia >"$(registro)")
}

# Pasta e .env com que o Compose subiu cada container desta instalação, uma linha "pasta|.env"
# por container (labels com.docker.compose.project.working_dir e .environment_file). O .env vem
# como foi passado ao Compose, vazio se ele subiu sem --env-file, e com vírgulas se foram vários.
# Os servidores de jogo não vêm do Compose e não têm essas labels: não provam nada, nem a favor
# nem contra.
pastas_de_origem() {
  local f=() l
  mapfile -t f < <(filtro)
  while IFS= read -r l || [[ -n "$l" ]]; do
    [[ -z "${l%%|*}" ]] || printf '%s\n' "$l"
  done < <(docker ps -a "${f[@]}" --format '{{.Label "com.docker.compose.project.working_dir"}}|{{.Label "com.docker.compose.project.environment_file"}}' 2>/dev/null)
}

# O container foi subido desta pasta com exatamente este .env (um só, o mesmo arquivo)?
subido_daqui() { [[ "$(canonico "$1")" == "$(canonico "$RAIZ")" && -n "$2" && "$2" != *,* && "$(canonico "$2")" == "$(canonico "$ENV_FILE")" ]]; }

# A instalação com este prefixo é desta cópia (este .env e esta pasta)? Só com prova positiva:
# - o .env já tem a senha do banco (o .env.example copiado à mão vem sem ela);
# - todo container do Compose desta instalação foi subido desta pasta e com este mesmo .env
#   (outro arquivo na mesma pasta, com o mesmo prefixo, não serve);
# - o registro do prefixo aponta para este .env e esta pasta. Sem registro (instalação feita
#   antes dele), vale como prova um container do Compose subido desta pasta com este .env.
# Sem registro e sem container do Compose, só é desta pasta quando não existe nada com as duas
# labels (instalação nova). Se sobrou um volume ou um servidor de jogo, a origem é incerta: não é.
instalacao_desta_pasta() {
  [[ -n "$(env_get JAMALIA_DB_PASSWORD)" ]] || return 1
  local p e achou=nao
  while IFS='|' read -r p e; do
    subido_daqui "$p" "$e" || return 1
    achou=sim
  done < <(pastas_de_origem)
  if [[ -f "$(registro)" ]]; then
    [[ "$(cat "$(registro)")" == "$(esta_copia)" ]]
  elif [[ "$achou" == sim ]]; then
    return 0
  else
    [[ -z "$(ids_do_jamalia ps -a 2>/dev/null)$(ids_do_jamalia volume ls 2>/dev/null)" ]]
  fi
}

# Origem incerta: este .env veio de um instalar (tem a senha), mas não dá para saber com que .env
# a instalação foi subida: um container do Compose desta pasta não mostra o .env (subido sem
# --env-file ou com vários), ou sobrou algo com as duas labels (volume do banco ou servidor de
# jogo) sem registro da dona nem container do Compose.
origem_incerta() {
  [[ -n "$(env_get JAMALIA_DB_PASSWORD)" ]] || return 1
  local p e
  while IFS='|' read -r p e; do
    [[ "$(canonico "$p")" != "$(canonico "$RAIZ")" || (-n "$e" && "$e" != *,*) ]] || return 0
  done < <(pastas_de_origem)
  [[ ! -f "$(registro)" && -z "$(pastas_de_origem)" ]] &&
    [[ -n "$(ids_do_jamalia ps -a 2>/dev/null)$(ids_do_jamalia volume ls 2>/dev/null)" ]]
}
# Pasta e .env de um container do Compose que não foi subido daqui com este .env, para a mensagem.
onde_foi_subida() {
  local p e
  while IFS='|' read -r p e; do
    subido_daqui "$p" "$e" || {
      printf ': o Docker mostra o painel subido de %s com %s' "$p" "${e:-?}"
      return 0
    }
  done < <(pastas_de_origem)
  return 0
}
texto_origem_incerta() {
  printf '%s' "Não dá para saber de que pasta é a instalação '$(instancia)' nem com que .env ela foi subida: sobrou só o banco ou um servidor de jogo dela, sem registro da dona ($(registro)), ou o painel foi subido sem --env-file. Se ela é mesmo desta pasta e deste .env, suba o painel uma vez daqui (cd $RAIZ && docker compose -p $(instancia) --env-file $ENV_FILE up -d --force-recreate) e rode o comando de novo: o script grava o registro. Se não é, rode na pasta e com o .env que instalaram, ou use outro prefixo."
}

# --- Checagens (E1-03) ------------------------------------------------------------------

validar() {
  local inst k p
  inst="$(instancia)"
  [[ "$inst" =~ ^[a-z0-9][a-z0-9-]{0,31}$ ]] ||
    erro "Prefixo inválido: '$inst'. Use de 1 a 32 letras minúsculas, números e hífen, começando por letra ou número."
  local atual
  atual="$(env_get JAMALIA_INSTANCE)"
  if [[ -n "${OPC[JAMALIA_INSTANCE]:-}" && -n "$atual" && "$atual" != "${OPC[JAMALIA_INSTANCE]}" ]]; then
    erro "O $ENV_FILE já é da instalação '$atual'. Para outra instalação, use outro arquivo com --env."
  fi
  declare -A vistas=()
  for k in "${PORTAS[@]}"; do
    p="$(cfg "$k")"
    if [[ ! "$p" =~ ^[0-9]+$ ]] || ((p < 1024 || p > 65535)); then
      erro "Porta do ${NOME_DA_PORTA[$k]} inválida: '$p'. Use um número de 1024 a 65535."
    fi
    [[ -z "${vistas[$p]:-}" ]] || erro "A porta $p está repetida (${vistas[$p]} e ${NOME_DA_PORTA[$k]}). Use uma porta para cada um."
    vistas[$p]="${NOME_DA_PORTA[$k]}"
  done
  [[ "$(pasta_wings)" =~ ^(/[A-Za-z0-9_][A-Za-z0-9._-]*)+$ ]] ||
    erro "Pasta do Wings inválida: '$(pasta_wings)'. Use um caminho absoluto, sem espaços."
}

porta_ocupada() {
  if command -v ss >/dev/null 2>&1; then
    ss -Hltn 2>/dev/null | awk '{ print $4 }' | grep -E "[:.]$1\$" >/dev/null
  else
    (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
  fi
}

# Porta publicada por um container desta mesma instalação (rodar o instalar de novo não falha).
porta_nossa() {
  [[ "$NOSSA" == sim ]] || return 1
  local f=()
  mapfile -t f < <(filtro)
  docker ps "${f[@]}" --format '{{.Ports}}' 2>/dev/null | grep -E "[:.]$1->" >/dev/null
}

# Primeira pasta que já existe subindo a partir do caminho (para medir o disco antes de criar).
pasta_existente() {
  local d="$1"
  while [[ ! -d "$d" ]]; do d="$(dirname "$d")"; done
  printf '%s' "$d"
}

verificar() {
  local faltas=() resumo=() info
  NOSSA=nao
  if ! command -v docker >/dev/null 2>&1; then
    faltas+=("Docker não encontrado. Instale o Docker Engine: https://docs.docker.com/engine/install/")
  elif ! info="$(docker info --format '{{.ServerVersion}}' 2>&1)"; then
    if [[ "$info" == *"permission denied"* ]]; then
      faltas+=("Seu usuário não tem acesso ao Docker. Peça para o dono da máquina rodar: sudo usermod -aG docker $USER (depois saia e entre de novo)")
    else
      faltas+=("O Docker não está rodando. Peça para o dono da máquina rodar: sudo systemctl start docker")
    fi
  elif ! docker compose version >/dev/null 2>&1; then
    faltas+=("Falta o Docker Compose v2 (comando 'docker compose'): https://docs.docker.com/compose/install/linux/")
  else
    resumo+=("Docker $info")
    # Instalação nova (sem .env, .env feito à mão ou de outra cópia): o prefixo não pode ser de
    # outra instalação já nesta máquina.
    if instalacao_desta_pasta; then
      NOSSA=sim
    elif origem_incerta; then
      faltas+=("$(texto_origem_incerta)")
    elif [[ -f "$(registro)" || -n "$(ids_do_jamalia ps -a)$(ids_do_jamalia volume ls)" ]]; then
      if [[ -f "$ENV_FILE" ]]; then
        faltas+=("O prefixo '$(instancia)' do $ENV_FILE já é de outra instalação nesta máquina (de outra pasta ou outro .env)$(onde_foi_subida). Troque o JAMALIA_INSTANCE nesse arquivo ou use um .env novo com --env e --prefixo NOME.")
      else
        faltas+=("Já existe uma instalação com o prefixo '$(instancia)' nesta máquina (de outra pasta ou outro .env). Escolha outro com --prefixo NOME.")
      fi
    fi
  fi
  command -v curl >/dev/null 2>&1 || faltas+=("Falta o curl. Peça para o dono da máquina rodar: sudo apt install curl")

  local livre_kb
  livre_kb="$(awk '/^MemAvailable:/ { print $2 }' "$MEMINFO" 2>/dev/null || true)"
  if [[ -z "$livre_kb" ]]; then
    faltas+=("Não consegui ler a memória livre em $MEMINFO.")
  elif ((livre_kb / 1024 < MIN_MEM_MB)); then
    faltas+=("Memória livre: $((livre_kb / 1024)) MiB. O mínimo é $MIN_MEM_MB MiB (banco, API, painel, Wings e um servidor de Minecraft). Feche programas ou use outra máquina.")
  else
    resumo+=("memória livre $((livre_kb / 1024)) MiB")
  fi

  local dir livre montagem
  declare -A medidas=()
  for dir in "$RAIZ" "$(pasta_existente "$(pasta_wings)")"; do
    montagem="$(df -P "$dir" | awk 'NR == 2 { print $6 }')"
    [[ -z "${medidas[$montagem]:-}" ]] || continue
    medidas[$montagem]=1
    livre="$(df -Pm "$dir" | awk 'NR == 2 { print $4 }')"
    if ((livre < MIN_DISK_MB)); then
      faltas+=("Disco livre em $dir: $livre MiB. O mínimo é $MIN_DISK_MB MiB.")
    else
      resumo+=("disco livre $livre MiB em $montagem")
    fi
  done

  local k p
  for k in "${PORTAS[@]}"; do
    p="$(cfg "$k")"
    if porta_ocupada "$p" && ! porta_nossa "$p"; then
      faltas+=("A porta $p (${NOME_DA_PORTA[$k]}) já está em uso por outro programa. Escolha outra com ${OPCAO_DA_PORTA[$k]} N.")
    fi
  done

  if ((${#faltas[@]})); then
    msg "Não dá para instalar ainda. Falta resolver:" >&2
    printf '  - %s\n' "${faltas[@]}" >&2
    erro "Nada foi instalado nem alterado."
  fi
  msg "Máquina pronta: $(printf '%s, ' "${resumo[@]}")portas livres."
}

# --- Instalar (E1-01 e E1-04) -------------------------------------------------------------

gerar_env() {
  if [[ ! -f "$ENV_FILE" ]]; then
    (umask 077 && cp "$RAIZ/.env.example" "$ENV_FILE")
    env_set JAMALIA_WEB_SIMULADO false
  fi
  chmod 600 "$ENV_FILE"
  local k
  for k in JAMALIA_INSTANCE "${PORTAS[@]}"; do
    [[ "$(env_get "$k")" == "$(cfg "$k")" ]] || env_set "$k" "$(cfg "$k")"
  done
  [[ "$(env_get JAMALIA_WINGS_DIR)" == "$(pasta_wings)" ]] || env_set JAMALIA_WINGS_DIR "$(pasta_wings)"
  [[ -n "$(env_get JAMALIA_UID)" ]] || env_set JAMALIA_UID "$(id -u)"
  [[ -n "$(env_get JAMALIA_GID)" ]] || env_set JAMALIA_GID "$(id -g)"
  [[ -n "$(env_get JAMALIA_DOCKER_GID)" ]] || env_set JAMALIA_DOCKER_GID "$(stat -c %g "$DOCKER_SOCK")"

  # Senhas e chaves novas a cada instalação; as que já existem nunca são trocadas.
  local par gerados=()
  for par in JAMALIA_DB_PASSWORD:24 JAMALIA_SETUP_TOKEN:24 JAMALIA_SECRET_KEY:32; do
    k="${par%%:*}"
    if [[ -z "$(env_get "$k")" ]]; then
      env_set "$k" "$(segredo "${par##*:}")"
      gerados+=("$k")
    fi
  done
  if ((${#gerados[@]})); then
    msg "Senhas e chaves novas em $ENV_FILE (só o seu usuário lê): ${gerados[*]}."
  else
    msg "Senhas e chaves mantidas em $ENV_FILE."
  fi
  msg "ATENÇÃO: guarde uma cópia da JAMALIA_SECRET_KEY fora desta máquina e não a perca. Ela cifra os tokens"
  msg "das máquinas: sem a chave original o painel não fala mais com elas e é preciso cadastrá-las de novo."
}

esperar_api() {
  local url fim
  url="http://127.0.0.1:$(cfg JAMALIA_API_PORT)/api/v1/health"
  fim=$((SECONDS + ESPERA_API_S))
  until curl -fsS -m 3 -o /dev/null "$url" 2>/dev/null; do
    ((SECONDS < fim)) || erro "A API não respondeu em $url. Veja os logs com: docker logs $(instancia)-api"
    sleep 2
  done
}

instalar() {
  validar
  verificar
  gerar_env
  gravar_registro
  local dir
  dir="$(pasta_wings)"
  [[ -d "$dir" ]] || (umask 077 && mkdir -p "$dir")
  msg "Subindo banco, API e painel (a primeira vez demora alguns minutos)..."
  compose up -d --build
  esperar_api
  msg ""
  msg "Jamalia Cloud instalado (prefixo $(instancia))."
  msg "  Painel: http://localhost:$(cfg JAMALIA_WEB_PORT)"
  msg "  Crie a conta do dono no painel, uma única vez. O código de instalação está no .env:"
  msg "    grep ^JAMALIA_SETUP_TOKEN= $ENV_FILE | cut -d= -f2"
  msg "  Depois, ligue esta máquina seguindo \"Ligar uma máquina\" no README."
  msg "  O script não abre portas no roteador nem no firewall: isso fica com você."
}

# --- Linha de comando ---------------------------------------------------------------------

caminho_absoluto() { [[ "$1" == /* ]] && printf '%s' "$1" || printf '%s/%s' "$PWD" "$1"; }

COMANDO="${1:-}"
[[ $# -eq 0 ]] || shift
while [[ $# -gt 0 ]]; do
  case "$1" in
  -h | --help) uso && exit 0 ;;
  esac
  [[ $# -ge 2 ]] || erro "Falta o valor de $1."
  case "$1" in
  --env) ENV_FILE="$(caminho_absoluto "$2")" ;;
  --prefixo) OPC[JAMALIA_INSTANCE]="$2" ;;
  --porta-web) OPC[JAMALIA_WEB_PORT]="$2" ;;
  --porta-api) OPC[JAMALIA_API_PORT]="$2" ;;
  --porta-banco) OPC[JAMALIA_DB_PORT]="$2" ;;
  --porta-wings) OPC[JAMALIA_WINGS_PORT]="$2" ;;
  --porta-sftp) OPC[JAMALIA_WINGS_SFTP_PORT]="$2" ;;
  --pasta-wings) OPC[JAMALIA_WINGS_DIR]="$(caminho_absoluto "$2")" ;;
  *) erro "Opção desconhecida: $1 (veja scripts/jamalia.sh --help)" ;;
  esac
  shift 2
done

case "$COMANDO" in
verificar) validar && verificar ;;
instalar) instalar ;;
-h | --help | "") uso ;;
*) erro "Comando desconhecido: $COMANDO (veja scripts/jamalia.sh --help)" ;;
esac
