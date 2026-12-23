#!/usr/bin/env bash
# Jamalia Cloud: instala o sistema numa máquina Linux com Docker e Docker Compose, e depois
# sobe, desce, mostra o estado e desinstala. Passo a passo no README.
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
APAGAR_DADOS=0
CONFIRMAR=""
CONFIG=""
USUARIO=""
NOME_MAQUINA="Esta máquina"
ENDERECO="127.0.0.1"
MAQUINA_ID=""
SESSAO=""
LOGADO=0
NOSSA=nao

uso() {
  cat <<'EOF'
Uso: scripts/jamalia.sh <comando> [opções]

Comandos
  verificar     confere Docker, Compose, memória, disco e portas, sem instalar nada
  instalar      confere a máquina, gera o .env com senhas novas e sobe banco, API e painel
  subir         sobe o que já foi instalado
  descer        desce o Wings, os servidores de jogo e o painel, sem apagar dados
  estado        mostra o que está no ar
  wings         liga esta máquina ao painel: cadastra a máquina e sobe o Wings; com --config,
                usa o config.yml baixado do painel (numa máquina sem o painel, instala só o Wings)
  desinstalar   remove containers, redes e imagens desta instalação e mantém os dados
                (banco, pasta do Wings e .env), a não ser com --apagar-dados

Opções
  --env ARQUIVO        .env desta instalação (padrão: .env na raiz do repositório)
  --prefixo NOME       prefixo da instalação (padrão: jamalia; só na primeira instalação)
  --porta-web N  --porta-api N  --porta-banco N  --porta-wings N  --porta-sftp N
  --pasta-wings DIR    pasta dos dados do Wings (padrão: ~/<prefixo>-wings; fica gravada no .env)
  --usuario NOME       com wings: usuário do dono no painel (a senha é pedida sem aparecer)
  --nome NOME          com wings: nome da máquina no painel (padrão: Esta máquina)
  --endereco IP        com wings: endereço que os jogadores usam para entrar (padrão: 127.0.0.1)
  --config ARQUIVO     com wings: config.yml baixado em Máquinas, no painel
  --apagar-dados       com desinstalar: apaga também o banco, a pasta do Wings gravada no .env
                       (só se tiver a marca desta instalação) e o .env
  --confirmar NOME     confirma a desinstalação sem perguntar (NOME = prefixo)

Só a cópia que instalou (a mesma pasta do repositório e o mesmo .env) sobe, desce, mostra
ou desinstala a instalação. O registro fica em ~/.local/state/jamalia/instalacoes/<prefixo>.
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

exige_env() {
  [[ -f "$ENV_FILE" ]] || erro "Não achei $ENV_FILE. Instale primeiro: scripts/jamalia.sh instalar"
}

# --- Docker: tudo filtrado pelas duas labels desta instalação -------------------------------

# O projeto do Compose é sempre o prefixo do .env (as variáveis do terminal já não chegam ao Docker).
compose() { COMPOSE_PROJECT_NAME="$(instancia)" docker compose --project-directory "$RAIZ" --env-file "$ENV_FILE" -f "$RAIZ/docker-compose.yml" "$@"; }
compose_wings() { COMPOSE_PROJECT_NAME="$(instancia)-wings" docker compose --project-directory "$RAIZ" --env-file "$ENV_FILE" -f "$RAIZ/docker-compose.wings.yml" "$@"; }

# Filtro das duas labels juntas: io.jamalia.managed=true e io.jamalia.instance=<prefixo>.
filtro() { printf -- '--filter\nlabel=io.jamalia.managed=true\n--filter\nlabel=io.jamalia.instance=%s\n' "$(instancia)"; }

# Lista ids de um tipo (ps -a, volume ls, network ls, image ls) com o filtro das duas labels.
ids_do_jamalia() {
  local f=()
  mapfile -t f < <(filtro)
  docker "$@" -q "${f[@]}"
}

# Containers de jogo: os do Wings levam também a label io.jamalia.server.
ids_de_jogos() { ids_do_jamalia ps -a --filter label=io.jamalia.server; }

# Jogos criados antes da label io.jamalia.instance: ficam na rede de jogos desta instalação
# (<prefixo>-wings), com io.jamalia.managed=true e io.jamalia.server, mas sem a label da instalação.
# Ganham a label na próxima vez que forem ligados pelo painel (o Wings recria o container).
ids_de_jogos_antigos() {
  docker ps -a --filter "network=$(instancia)-wings" --filter label=io.jamalia.managed=true \
    --filter label=io.jamalia.server --format '{{.ID}} {{.Label "io.jamalia.instance"}}' 2>/dev/null |
    awk 'NF == 1 { print $1 }'
}

# Jogos desta instalação: os com as duas labels e os antigos da rede de jogos. Avisa dos antigos.
todos_os_jogos() {
  local antigos=()
  mapfile -t antigos < <(ids_de_jogos_antigos)
  if ((${#antigos[@]})); then
    msg "Aviso: ${#antigos[@]} servidor(es) de jogo sem a label da instalação (criados antes dela) achados" >&2
    msg "pela rede $(instancia)-wings. Ligue cada um uma vez pelo painel para ele ganhar a label." >&2
  fi
  printf '%s\n' "$(ids_de_jogos)" "${antigos[@]}" | awk 'NF && !visto[$1]++ { print $1 }'
}

wings_instalado() { [[ -f "$(pasta_wings)/config.yml" ]]; }

# Instalação só do Wings (máquina sem o painel): não há banco, API nem painel para subir.
so_wings() { [[ "$(env_get JAMALIA_SO_WINGS)" == true ]]; }

# Marca gravada pelo instalar na pasta do Wings: o desinstalar --apagar-dados só apaga a pasta
# que tem a marca com o prefixo desta instalação. Pasta que já existia com arquivos não ganha marca.
MARCA=.jamalia-instalacao

pasta_vazia() {
  local f
  for f in "$1"/* "$1"/.[!.]* "$1"/..?*; do
    [[ ! -e "$f" && ! -L "$f" ]] || return 1
  done
}

# Registro da dona de cada prefixo: o .env e a pasta do repositório que instalaram. Fica fora do
# repositório e dos containers, então vale mesmo com a instalação descida (sem containers). Só sai
# com desinstalar --apagar-dados.
REGISTROS="${XDG_STATE_HOME:-$HOME/.local/state}/jamalia/instalacoes"
registro() { printf '%s/%s' "$REGISTROS" "$(instancia)"; }
# Caminho real de um arquivo ou pasta: sem "./", "..", nem links. Um link para o mesmo arquivo
# conta como o mesmo arquivo; outro nome, uma cópia ou um link para outro arquivo, não.
canonico() { readlink -f -- "$1" 2>/dev/null || true; }
esta_copia() { printf 'env=%s\nraiz=%s\n' "$(canonico "$ENV_FILE")" "$(canonico "$RAIZ")"; }
gravar_registro() {
  (umask 077 && mkdir -p "$REGISTROS" && esta_copia >"$(registro)")
}

# Cria e marca a pasta do Wings ($1, com a marca atual $2). Pasta que já existia com arquivos
# não ganha a marca: o desinstalar --apagar-dados nunca a apaga.
marcar_pasta_wings() {
  local dir="$1" marca="$2"
  if [[ -z "$marca" && -d "$dir" ]] && ! pasta_vazia "$dir"; then
    msg "A pasta do Wings $dir já existia com arquivos: não marquei como desta instalação."
    msg "O desinstalar --apagar-dados não vai apagá-la; o que for do Jamalia, apague à mão."
  else
    [[ -d "$dir" ]] || (umask 077 && mkdir -p "$dir")
    [[ -n "$marca" ]] || instancia >"$dir/$MARCA"
  fi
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
# - o .env já tem a senha do banco (o .env.example copiado à mão vem sem ela), salvo na
#   instalação só do Wings, que não tem banco;
# - todo container do Compose desta instalação foi subido desta pasta e com este mesmo .env
#   (outro arquivo na mesma pasta, com o mesmo prefixo, não serve);
# - o registro do prefixo aponta para este .env e esta pasta. Sem registro (instalação feita
#   antes dele), vale como prova um container do Compose subido desta pasta com este .env.
# Sem registro e sem container do Compose, só é desta pasta quando não existe nada com as duas
# labels (instalação nova). Se sobrou um volume ou um servidor de jogo, a origem é incerta: não é.
instalacao_desta_pasta() {
  so_wings || [[ -n "$(env_get JAMALIA_DB_PASSWORD)" ]] || return 1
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

# Origem incerta: este .env veio de um instalar (tem a senha, ou é só do Wings), mas não dá para
# saber com que .env a instalação foi subida: um container do Compose desta pasta não mostra o
# .env (subido sem --env-file ou com vários), ou sobrou algo com as duas labels (volume do banco ou servidor de
# jogo) sem registro da dona nem container do Compose.
origem_incerta() {
  { so_wings || [[ -n "$(env_get JAMALIA_DB_PASSWORD)" ]]; } || return 1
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
  local o="o painel" c
  c="docker compose -p $(instancia) --env-file $ENV_FILE up -d --force-recreate"
  if so_wings; then
    o="o Wings"
    c="docker compose -p $(instancia)-wings --env-file $ENV_FILE -f docker-compose.wings.yml up -d --force-recreate"
  fi
  printf '%s' "Não dá para saber de que pasta é a instalação '$(instancia)' nem com que .env ela foi subida: sobrou só o banco ou um servidor de jogo dela, sem registro da dona ($(registro)), ou $o foi subido sem --env-file. Se ela é mesmo desta pasta e deste .env, suba $o uma vez daqui (cd $RAIZ && $c) e rode o comando de novo: o script grava o registro. Se não é, rode na pasta e com o .env que instalaram, ou use outro prefixo."
}

# subir, descer, estado e desinstalar: só na cópia dona da instalação, antes de qualquer ação.
exige_dona() {
  exige_env
  if instalacao_desta_pasta; then
    # Instalação de antes do registro, confirmada pelos containers do Compose desta pasta: grava
    # a dona antes de agir, para ela continuar reconhecida depois de descida (sem containers).
    [[ -f "$(registro)" || -z "$(pastas_de_origem)" ]] || gravar_registro
    return 0
  fi
  if origem_incerta; then
    msg "$(texto_origem_incerta)" >&2
  else
    msg "Esta cópia não é a dona da instalação '$(instancia)': ela foi instalada de outra pasta ou" >&2
    msg "com outro .env, ou este .env não veio do instalar. Rode o comando na cópia que instalou," >&2
    msg "com o .env dela. Se essa instalação não existe mais, veja o registro $(registro)." >&2
  fi
  erro "Nada foi alterado."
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
    [[ "${1:-}" != so_wings ]] || env_set JAMALIA_SO_WINGS true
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
  ! so_wings || return 0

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
  local dir marca
  dir="$(pasta_wings)"
  marca="$(cat "$dir/$MARCA" 2>/dev/null || true)"
  [[ -z "$marca" || "$marca" == "$(instancia)" ]] ||
    erro "A pasta do Wings $dir é da instalação '$marca'. Use outra com --pasta-wings DIR. Nada foi alterado."
  verificar
  gerar_env
  gravar_registro
  marcar_pasta_wings "$dir" "$marca"
  msg "Subindo banco, API e painel (a primeira vez demora alguns minutos)..."
  compose up -d --build
  esperar_api
  # Reinstalar depois de um desinstalar sem --apagar-dados: o Wings já tem o config.yml e volta junto.
  if wings_instalado; then
    msg "Religando o Wings desta máquina (o config.yml dele continua em $dir)..."
    compose_wings up -d
  fi
  msg ""
  msg "Jamalia Cloud instalado (prefixo $(instancia))."
  msg "  Painel: http://localhost:$(cfg JAMALIA_WEB_PORT)"
  msg "  Crie a conta do dono no painel, uma única vez. O código de instalação está no .env:"
  msg "    grep ^JAMALIA_SETUP_TOKEN= $ENV_FILE | cut -d= -f2"
  if wings_instalado; then
    msg "  O Wings desta máquina voltou junto. Para subir e descer tudo depois: scripts/jamalia.sh subir --env $ENV_FILE"
  else
    msg "  Depois, ligue esta máquina ao painel: scripts/jamalia.sh wings --env $ENV_FILE --usuario NOME"
  fi
  msg "  O script não abre portas no roteador nem no firewall: isso fica com você."
}

# --- Subir, descer e estado (E1-01) -------------------------------------------------------

subir() {
  exige_dona
  so_wings || compose up -d
  if wings_instalado; then compose_wings up -d; fi
  if so_wings; then
    msg "Wings no ar."
  else
    esperar_api
    msg "No ar. Painel: http://localhost:$(cfg JAMALIA_WEB_PORT)"
  fi
}

descer() {
  exige_dona
  if wings_instalado; then compose_wings down; fi
  # Para os jogos depois do Wings: ele guarda que estavam ligados e os liga de novo no subir.
  local ids
  ids="$(todos_os_jogos)"
  if [[ -n "$ids" ]]; then
    # shellcheck disable=SC2086
    docker stop $ids >/dev/null
  fi
  so_wings || compose down
  msg "Instalação $(instancia) fora do ar. Os dados continuam guardados."
}

estado() {
  exige_dona
  so_wings || compose ps
  if wings_instalado; then compose_wings ps; fi
  local ids=() id f=()
  mapfile -t ids < <(todos_os_jogos)
  msg ""
  msg "Servidores de jogo:"
  if ((${#ids[@]})); then
    for id in "${ids[@]}"; do f+=(--filter "id=$id"); done
    docker ps -a "${f[@]}" --format '  {{.Names}}  {{.Status}}  {{.Ports}}'
  else
    msg "  nenhum"
  fi
  if so_wings; then
    return 0
  elif curl -fsS -m 3 -o /dev/null "http://127.0.0.1:$(cfg JAMALIA_API_PORT)/api/v1/health" 2>/dev/null; then
    msg "API: respondendo. Painel: http://localhost:$(cfg JAMALIA_WEB_PORT)"
  else
    msg "API: fora do ar."
  fi
}

# --- Wings: ligar a máquina ao painel (E1-02) ----------------------------------------------

# Lê um campo simples do config.yml do Wings (a primeira linha "chave: valor"), sem as aspas.
yaml_valor() {
  awk -v k="$1" '{ sub(/^[ \t]+/, "") } index($0, k ": ") == 1 { v = substr($0, length(k) + 3); gsub(/^"|"$/, "", v); print v; exit }' "$2"
}

# Confere o config.yml contra esta instalação e o copia para a pasta do Wings, só para o dono.
usar_config() {
  local arq="$1" dir
  dir="$(pasta_wings)"
  [[ -f "$arq" ]] || erro "Não achei o arquivo $arq."
  [[ "$(yaml_valor name "$arq")" == "$(instancia)-wings" ]] ||
    erro "O $arq é de outra instalação, não da '$(instancia)'."
  [[ "$(yaml_valor port "$arq")" == "$(cfg JAMALIA_WINGS_PORT)" && "$(yaml_valor bind_port "$arq")" == "$(cfg JAMALIA_WINGS_SFTP_PORT)" ]] ||
    erro "As portas do $arq não batem com as desta instalação (Wings $(cfg JAMALIA_WINGS_PORT), SFTP $(cfg JAMALIA_WINGS_SFTP_PORT))."
  [[ "$(yaml_valor root_directory "$arq")" == "$dir" ]] || erro "A pasta no $arq não é $dir. Cadastre a máquina com essa pasta."
  local marca
  marca="$(cat "$dir/$MARCA" 2>/dev/null || true)"
  [[ -z "$marca" || "$marca" == "$(instancia)" ]] ||
    erro "A pasta do Wings $dir é da instalação '$marca'. Nada foi alterado."
  marcar_pasta_wings "$dir" "$marca"
  (umask 077 && cp "$arq" "$dir/config.yml.novo")
  mv "$dir/config.yml.novo" "$dir/config.yml"
}

# Chama a API desta instalação com a sessão em $SESSAO. Corpo da resposta em $SESSAO/resp;
# devolve o código HTTP. Com "-" no terceiro argumento, o corpo vem da entrada (nunca por argumento).
api() {
  local args=(-sS -m 15 -b "$SESSAO/cookies" -c "$SESSAO/cookies" -o "$SESSAO/resp" -w '%{http_code}' -X "$1")
  [[ $# -lt 3 ]] || args+=(-H 'content-type: application/json' --data-binary @-)
  curl "${args[@]}" "http://127.0.0.1:$(cfg JAMALIA_API_PORT)/api/v1$2" 2>/dev/null || true
}

cadastrar_maquina() {
  command -v jq >/dev/null 2>&1 || erro "Falta o jq. Peça para o dono da máquina rodar: sudo apt install jq"
  [[ -n "$USUARIO" ]] || erro "Diga o usuário do dono com --usuario NOME. A senha é pedida em seguida."
  local senha="" code
  if [[ -t 0 ]]; then
    read -rs -p "Senha de $USUARIO: " senha && echo
  else
    IFS= read -r senha || true
  fi
  [[ -n "$senha" ]] || erro "Faltou a senha do dono."
  code="$(U="$USUARIO" S="$senha" jq -n '{username: env.U, password: env.S}' | api POST /auth/login -)"
  senha=""
  [[ "$code" == 2?? ]] || erro "Não consegui entrar no painel como $USUARIO (resposta $code). Confira usuário e senha."
  LOGADO=1
  code="$(N="$NOME_MAQUINA" A="$ENDERECO" H="$(instancia)-wings" WP="$(cfg JAMALIA_WINGS_PORT)" SP="$(cfg JAMALIA_WINGS_SFTP_PORT)" \
    D="$(pasta_wings)" jq -n '{name: env.N, address: env.A, wingsHost: env.H, wingsPort: (env.WP | tonumber),
      sftpPort: (env.SP | tonumber), dataDir: env.D}' | api POST /machines -)"
  case "$code" in
  201) ;;
  409) erro "Já existe uma máquina chamada '$NOME_MAQUINA'. Use outro --nome, ou baixe o config.yml dela em Máquinas e rode: scripts/jamalia.sh wings --env $ENV_FILE --config ARQUIVO" ;;
  *) erro "O painel recusou o cadastro (resposta $code): $(jq -r '.message // empty' "$SESSAO/resp" 2>/dev/null)" ;;
  esac
  MAQUINA_ID="$(jq -r .machine.id "$SESSAO/resp")"
  (umask 077 && jq -er .wingsConfig "$SESSAO/resp" >"$SESSAO/config.yml")
  : >"$SESSAO/resp"
  usar_config "$SESSAO/config.yml"
  msg "Máquina '$NOME_MAQUINA' cadastrada. O config.yml (tem o token da máquina) está em $(pasta_wings), só para o seu usuário."
}

# Na saída, com ou sem erro: encerra a sessão do dono no painel e apaga a pasta temporária.
encerrar_sessao() {
  if ((LOGADO)); then api POST /auth/logout >/dev/null; fi
  rm -rf "$SESSAO"
}

esperar_maquina() {
  local fim=$((SECONDS + ESPERA_API_S))
  until [[ "$(api GET "/machines/$MAQUINA_ID")" == 200 && "$(jq -r .status "$SESSAO/resp")" == online ]]; do
    ((SECONDS < fim)) || erro "O Wings subiu, mas o painel ainda não o vê. Veja os logs com: docker logs $(instancia)-wings"
    sleep 3
  done
  msg "Máquina '$NOME_MAQUINA' respondendo ao painel. Já dá para criar servidores nela."
}

# Só o Wings, numa máquina sem o painel: os dados vêm do config.yml baixado do painel.
wings_remoto() {
  local arq="$1" remoto rede
  [[ -f "$arq" ]] || erro "Não achei o arquivo $arq."
  remoto="$(yaml_valor remote "$arq")"
  rede="$(yaml_valor name "$arq")"
  [[ "$rede" =~ ^([a-z0-9][a-z0-9-]{0,31})-wings$ && -n "$remoto" ]] || erro "O $arq não parece um config.yml do Jamalia Cloud."
  OPC[JAMALIA_INSTANCE]="${BASH_REMATCH[1]}"
  OPC[JAMALIA_WINGS_PORT]="$(yaml_valor port "$arq")"
  OPC[JAMALIA_WINGS_SFTP_PORT]="$(yaml_valor bind_port "$arq")"
  OPC[JAMALIA_WINGS_DIR]="$(yaml_valor root_directory "$arq")"
  if ! curl -sS -m 5 -o /dev/null "$remoto" 2>/dev/null; then
    msg "Esta máquina não alcança o painel em $remoto." >&2
    msg "Hoje o painel só liga o Wings da mesma máquina: sem HTTPS, a API fica fechada em 127.0.0.1." >&2
    msg "Para ligar outra máquina, o painel precisa estar publicado com HTTPS num endereço que ela alcance." >&2
    erro "Nada foi instalado nem alterado."
  fi
  PORTAS=(JAMALIA_WINGS_PORT JAMALIA_WINGS_SFTP_PORT)
  validar
  verificar
  gerar_env so_wings
  gravar_registro
  local rede_painel
  rede_painel="$(instancia)-internal"
  if ! docker network inspect "$rede_painel" >/dev/null 2>&1; then
    docker network create --label io.jamalia.managed=true --label "io.jamalia.instance=$(instancia)" "$rede_painel" >/dev/null
  fi
  usar_config "$arq"
  compose_wings up -d
  msg "Wings no ar. Confira em Máquinas, no painel, se esta máquina aparece como respondendo."
}

wings() {
  if [[ -n "$CONFIG" && ! -f "$ENV_FILE" ]]; then
    wings_remoto "$CONFIG"
    return
  fi
  exige_dona
  validar
  so_wings || esperar_api
  SESSAO="$(mktemp -d)"
  trap encerrar_sessao EXIT
  if [[ -n "$CONFIG" ]]; then
    usar_config "$CONFIG"
  elif ! wings_instalado; then
    cadastrar_maquina
  fi
  compose_wings up -d
  if [[ -n "$MAQUINA_ID" ]]; then
    esperar_maquina
  else
    msg "Wings no ar. Confira em Máquinas, no painel, se a máquina aparece como respondendo."
  fi
}

# --- Desinstalar --------------------------------------------------------------------------

confirmar() {
  local inst resp="$CONFIRMAR"
  inst="$(instancia)"
  if [[ -z "$resp" ]]; then
    msg "Isto remove os containers, as redes e as imagens da instalação '$inst'."
    if ((APAGAR_DADOS)); then
      msg "Com --apagar-dados, apaga também o banco (conta, máquinas e servidores), a pasta do Wings"
      msg "com os mundos salvos e o .env com as chaves. Não tem volta."
    fi
    # Só pergunta quando há alguém no terminal; sem terminal, não remove nada.
    if [[ -t 0 ]]; then
      read -r -p "Para confirmar, digite o prefixo ($inst): " resp || resp=""
    fi
  fi
  [[ "$resp" == "$inst" ]] || erro "A confirmação não bate com o prefixo '$inst'. Nada foi removido."
}

# Remove o que sobrou com as duas labels: remover_ids <tipo> <listagem...>, ex.: network network ls.
remover_ids() {
  local tipo="$1" ids
  shift
  ids="$(ids_do_jamalia "$@")"
  [[ -n "$ids" ]] || return 0
  # Não para no meio: o que não sair agora aparece na mensagem e o resto da remoção segue.
  # shellcheck disable=SC2086
  docker "$tipo" rm $ids >/dev/null || msg "Não consegui remover: $tipo $(tr '\n' ' ' <<<"$ids")(veja com docker $tipo inspect)." >&2
}

desinstalar() {
  exige_env
  validar
  exige_dona
  # Só a pasta gravada no .env desta instalação: --pasta-wings não vale aqui.
  [[ -z "${OPC[JAMALIA_WINGS_DIR]:-}" ]] ||
    erro "O desinstalar usa só a pasta do Wings gravada em $ENV_FILE. Tire o --pasta-wings. Nada foi removido."
  confirmar
  local inst dir
  inst="$(instancia)"
  dir="$(pasta_wings)"
  if wings_instalado; then compose_wings down --remove-orphans; fi
  local jogos
  jogos="$(todos_os_jogos)"
  # shellcheck disable=SC2086
  [[ -z "$jogos" ]] || docker rm -f $jogos >/dev/null
  so_wings || compose down --remove-orphans
  remover_ids network network ls
  remover_ids image image ls
  if ((APAGAR_DADOS)); then
    remover_ids volume volume ls
    if [[ -d "$dir" ]]; then
      if [[ "$(cat "$dir/$MARCA" 2>/dev/null || true)" != "$inst" ]]; then
        msg "Não apaguei $dir: a pasta não tem a marca desta instalação ($MARCA com '$inst')."
        msg "Confira o que tem nela e apague à mão se for mesmo do Jamalia."
      elif ! rm -rf -- "$dir" 2>/dev/null; then
        msg "Alguns arquivos de $dir são de outro usuário (criados pelos containers de jogo)."
        msg "Para terminar, o dono da máquina roda: sudo rm -rf -- '$dir'"
      fi
    fi
    # Por um link para o .env, apaga o link e o arquivo real (com as senhas), não só o link.
    rm -f -- "$ENV_FILE" "$(canonico "$ENV_FILE")" "$(registro)"
    msg "Instalação $inst removida, com o banco e o .env$([[ -d "$dir" ]] || printf ' e a pasta do Wings')."
  else
    msg "Instalação $inst removida. Ficaram guardados:"
    so_wings || msg "  - o banco, no volume $inst-postgres-data"
    msg "  - a pasta do Wings, com os mundos salvos: $dir"
    msg "  - as senhas e chaves: $ENV_FILE"
    msg "Para apagar também os dados: scripts/jamalia.sh desinstalar --env $ENV_FILE --apagar-dados"
  fi
  msg "Ficaram no Docker as imagens que outras instalações também usam (cerca de 1 GB): o Wings"
  msg "(ghcr.io/pelican/wings), o Java dos jogos (ghcr.io/pelican-eggs/yolks) e o banco (postgres)."
  msg "Para liberar o espaço, quando nenhuma outra instalação precisar delas: docker image ls e docker image rm."
}

# --- Linha de comando ---------------------------------------------------------------------

caminho_absoluto() { [[ "$1" == /* ]] && printf '%s' "$1" || printf '%s/%s' "$PWD" "$1"; }

COMANDO="${1:-}"
[[ $# -eq 0 ]] || shift
while [[ $# -gt 0 ]]; do
  case "$1" in
  --apagar-dados) APAGAR_DADOS=1 && shift && continue ;;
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
  --confirmar) CONFIRMAR="$2" ;;
  --usuario) USUARIO="$2" ;;
  --nome) NOME_MAQUINA="$2" ;;
  --endereco) ENDERECO="$2" ;;
  --config) CONFIG="$(caminho_absoluto "$2")" ;;
  *) erro "Opção desconhecida: $1 (veja scripts/jamalia.sh --help)" ;;
  esac
  shift 2
done

case "$COMANDO" in
verificar) validar && verificar ;;
instalar) instalar ;;
subir) subir ;;
descer) descer ;;
estado) estado ;;
wings) wings ;;
desinstalar) desinstalar ;;
-h | --help | "") uso ;;
*) erro "Comando desconhecido: $COMANDO (veja scripts/jamalia.sh --help)" ;;
esac
