# Jamalia Cloud

Painel para gerenciar servidores de jogos, com revisões, ambientes, logs, editor de arquivos e monitoramento de longo prazo em um só lugar.

**Situação:** etapa 1 em construção. Já sobem o banco, a API com o login do dono e o painel web. Máquinas e servidores usam a API real: criar, aceitar a EULA, ligar, console, arquivos e jogadores.

## Estrutura

| Pasta | O que tem |
|---|---|
| `apps/api` | API em Node.js + TypeScript (Fastify, Drizzle e PostgreSQL) |
| `apps/web` | Painel em Next.js + TypeScript (telas da etapa 1) |
| `docs` | Requisitos e documentação |
| `scripts` | `ci-local.sh` (formatação, tipos, build e testes) e `e2e-web.sh` (testes do painel no navegador) |

## Subir local no WSL

Precisa de Ubuntu no WSL com Docker e Docker Compose. Os comandos rodam na pasta do repositório.

1. Crie o `.env` com senhas novas (ele nunca vai para o git):

   ```bash
   cp .env.example .env
   sed -i "s/^JAMALIA_DB_PASSWORD=.*/JAMALIA_DB_PASSWORD=$(openssl rand -hex 24)/" .env
   sed -i "s/^JAMALIA_SETUP_TOKEN=.*/JAMALIA_SETUP_TOKEN=$(openssl rand -hex 24)/" .env
   sed -i "s/^JAMALIA_SECRET_KEY=.*/JAMALIA_SECRET_KEY=$(openssl rand -hex 32)/" .env
   ```

2. Suba o banco, a API e o painel. As portas ficam no `.env` (painel na 8120, API na 8130 e banco na 5440, só nesta máquina):

   ```bash
   docker compose up -d --build
   curl http://localhost:8130/api/v1/health   # {"status":"ok"}
   ```

3. Abra http://localhost:8120 e crie a conta do dono, uma única vez. O código de instalação é o `JAMALIA_SETUP_TOKEN` do `.env`:

   ```bash
   grep ^JAMALIA_SETUP_TOKEN= .env | cut -d= -f2
   ```

   Sem o painel, dá para criar a conta pela API:

   ```bash
   TOKEN=$(grep ^JAMALIA_SETUP_TOKEN= .env | cut -d= -f2)
   curl -c cookies.txt -H 'content-type: application/json' \
     -d "{\"setupToken\":\"$TOKEN\",\"username\":\"dono\",\"password\":\"troque-por-uma-senha-longa\"}" \
     http://localhost:8130/api/v1/auth/setup
   curl -b cookies.txt http://localhost:8130/api/v1/auth/me
   ```

4. Para descer: `docker compose down`. Os dados ficam no volume `jamalia-postgres-data`. O `docker compose down -v` apaga o banco.

O Compose só cria o que leva o prefixo da instância (`jamalia-` por padrão) e a label `io.jamalia.managed=true`; nada de outros projetos é tocado.

**Segunda instalação na mesma máquina** (para testar sem derrubar a principal): use outra pasta e, no `.env` dela, mude o prefixo e as portas. Exemplo:

```bash
sed -i -e "s/^JAMALIA_INSTANCE=.*/JAMALIA_INSTANCE=jamalia-teste/" \
  -e "s/^JAMALIA_WEB_PORT=.*/JAMALIA_WEB_PORT=8121/" \
  -e "s/^JAMALIA_API_PORT=.*/JAMALIA_API_PORT=8131/" -e "s/^JAMALIA_DB_PORT=.*/JAMALIA_DB_PORT=5441/" .env
```

## Ligar uma máquina (Wings)

Use o [Wings do Pelican v1.0.0](https://github.com/pelican/wings/releases/tag/v1.0.0). O Compose fixa a imagem oficial por digest. A [CVE-2026-52855](https://github.com/advisories/GHSA-pfvc-3p5h-x7h6) descreve uma exposição no Pterodactyl. O [código desta versão do Pelican](https://github.com/pelican/wings/blob/v1.0.0/parser/parser.go#L519-L554) fornece aos modelos apenas a interface de rede do Docker, sem o token. Confira os [avisos do projeto](https://github.com/pelican/wings/security) antes de atualizar.

> **Atenção** O socket do Docker (`/var/run/docker.sock`) dá ao Wings amplo controle da máquina, mesmo rodando sem root. Trate o `config.yml` como senha. Use só em uma máquina de confiança. Até haver HTTPS, o painel fala com o Wings local pela rede Docker e as portas publicadas ficam em `127.0.0.1`.

O exemplo usa a instalação padrão, `jq` e o `cookies.txt` da sessão do dono criada acima. Para outra instância, ajuste prefixo, pasta, porta da API e as duas portas do Wings nos comandos e no `.env`. Cada instância precisa de pasta própria. Se já tinha um `.env`, adicione os campos novos de `.env.example`, gere a chave de 32 bytes uma única vez e recrie a API com o Compose. Guarde a `JAMALIA_SECRET_KEY` original. Sem ela o painel não recupera os tokens.

1. Prepare uma pasta nova na sua conta do WSL. Use o mesmo caminho dentro e fora do container, sem espaços.

   ```bash
   DIR="$HOME/jamalia-wings"
   mkdir -m 700 "$DIR" "$DIR/backups"
   sed -i -e "s#^JAMALIA_WINGS_DIR=.*#JAMALIA_WINGS_DIR=$DIR#" \
     -e "s/^JAMALIA_UID=.*/JAMALIA_UID=$(id -u)/" -e "s/^JAMALIA_GID=.*/JAMALIA_GID=$(id -g)/" \
     -e "s/^JAMALIA_DOCKER_GID=.*/JAMALIA_DOCKER_GID=$(stat -c %g /var/run/docker.sock)/" .env
   ```

2. Pelo painel: em Máquinas, Cadastrar máquina, e salve o `config.yml` baixado em `$DIR`. Ou pela API, salvando a configuração sem imprimir o token. `wingsHost` deve ser o nome interno `<prefixo>-wings`. `address` é o endereço de jogo. Use duas portas diferentes.

   ```bash
   (set -eo pipefail
    umask 077
    test ! -e "$DIR/config.yml"
    jq -nc --arg dataDir "$DIR" '{name:"WSL", address:"127.0.0.1", wingsHost:"jamalia-wings", wingsPort:8140, sftpPort:2022, dataDir:$dataDir}' |
      curl -fsS -b cookies.txt -H 'content-type: application/json' -d @- http://localhost:8130/api/v1/machines |
      jq -er '.wingsConfig // empty' > "$DIR/config.tmp"
    mv "$DIR/config.tmp" "$DIR/config.yml")
   ```

3. Suba o Wings e consulte a lista. Se necessário, repita o último comando depois de 10 segundos.

   ```bash
   docker compose -f docker-compose.wings.yml up -d
   curl -fsS -b cookies.txt http://localhost:8130/api/v1/machines | jq '.machines[] | {name,status,lastSeenAt,wingsVersion}'
   ```

O painel consulta o Wings a cada 10 segundos. A máquina fica `online` até passar 30 segundos sem resposta. Sem jogos, o Wings lê o arquivo local, busca uma lista vazia em `GET /api/remote/servers` e chama `POST /api/remote/servers/reset`. Para baixar o mesmo arquivo novamente, use `GET /api/v1/machines/{id}/wings-config` com a sessão do dono. Desça o Wings antes do painel com `docker compose -f docker-compose.wings.yml down`.

Limites de cada servidor de jogo: a memória é a escolhida no formulário. CPU e disco não têm limite por padrão, e o servidor usa o que a máquina tiver. Para pôr um teto igual para todos, defina no `.env` `JAMALIA_GAME_CPU_PERCENT` (em % de um núcleo, 200 = 2 núcleos) e `JAMALIA_GAME_DISK_MB` (em MiB, 20480 = 20 GiB) e recrie a API com o Compose. Vale para servidores criados ou religados depois disso. Passado o limite de disco, o Wings desliga o servidor e não deixa ligar de novo. `0` volta a ser sem limite.

Backups do mundo: o painel faz um por dia às 4 h, um antes de cada publicação e um antes de voltar para uma revisão. Ficam os 7 diários mais novos, 4 semanais (o primeiro diário de cada semana), 10 de publicação e 10 de antes de voltar; o manual só sai quando o dono apaga. Para mudar a hora, defina no `.env` `JAMALIA_BACKUP_DAILY_HOUR` (0 a 23) e, se precisar, o fuso em `JAMALIA_TZ` (padrão `UTC`, o mesmo do Wings; por exemplo `America/Sao_Paulo`), e recrie a API com o Compose. `JAMALIA_BACKUP_WAIT_SECONDS` (1 a 3600, padrão 600) é quanto publicar e voltar esperam a cópia terminar.

Pasta dos backups: por padrão, `backups` dentro da pasta do Wings. Para guardar em outro disco (no WSL, o D: do Windows fica em `/mnt/d`), escolha uma pasta fora da pasta do Wings pela API e salve o `config.yml` novo que volta. Depois ponha a mesma pasta em `JAMALIA_BACKUP_DIR` no `.env`, mova para ela os backups que já existem e recrie o Wings. Os backups que ficarem na pasta antiga aparecem na lista, mas não restauram.

```bash
BK=/mnt/d/jamalia-backups
mkdir -p "$BK"
(set -eo pipefail
 umask 077
 jq -nc --arg dir "$BK" '{backupDir:$dir}' |
   curl -fsS -X PUT -b cookies.txt -H 'content-type: application/json' -d @- \
     http://localhost:8130/api/v1/machines/<id>/backup-dir |
   jq -er '.wingsConfig // empty' > "$DIR/config.tmp"
 mv "$DIR/config.tmp" "$DIR/config.yml")
sed -i "s#^JAMALIA_BACKUP_DIR=.*#JAMALIA_BACKUP_DIR=$BK#" .env
docker compose -f docker-compose.wings.yml down
mv "$DIR"/backups/* "$BK"/ 2>/dev/null || true
docker compose -f docker-compose.wings.yml up -d
```

Para voltar ao padrão, mande `{"backupDir":null}`, apague `JAMALIA_BACKUP_DIR` do `.env` e faça o mesmo caminho ao contrário. Enquanto um backup ou uma restauração da máquina não termina, o painel não troca a pasta.

## Desenvolvimento

```bash
mise install          # Node e pnpm nas versões do mise.toml
pnpm install
./scripts/ci-local.sh # sobe um PostgreSQL temporário, roda tudo e apaga só ele no final
```

Painel com recarga automática, usando a API do Compose (ou outra, em `JAMALIA_API_URL`):

```bash
docker compose up -d postgres api
pnpm --filter @jamalia/web dev        # http://localhost:8120
./scripts/e2e-web.sh                  # depois de "pnpm build": testes do painel no navegador
```

O painel repassa `/api/v1/*` para a API: navegador e API ficam no mesmo endereço e o cookie de sessão funciona sem CORS. Não há mais modo simulado: todas as telas usam as rotas reais. Para o console funcionar, o endereço do painel precisa estar em `JAMALIA_PANEL_ORIGINS`.

Mudou o `apps/api/src/db/schema.ts`? Gere a migração com `pnpm --filter @jamalia/api db:generate`. A API aplica as migrações sozinha ao iniciar.

## Etapas

1. **Jogável:** instalar o sistema, criar um servidor de Minecraft Java pelo painel e jogar com amigos.
2. **Revisões, backups, plugins e mods:** publicar mudanças, voltar atrás e instalar extensões pelo painel.
3. **Ambientes e editor:** testar em uma cópia, promover para a produção e editar arquivos com o VS Code no navegador.
4. **Monitoramento:** métricas por 90 dias e logs por 30 dias.

## Tecnologias previstas

- TypeScript, Next.js, Node.js e PostgreSQL no painel, escrito do zero
- Wings, do Pelican, para controlar os jogos em cada máquina
- Gitea, Prometheus, Grafana e code-server como integrações
- Linux com Docker e Docker Compose

## Documentos

- [Requisitos iniciais](docs/requisitos-iniciais.md)
- [Contrato da API (OpenAPI)](docs/api/openapi.yaml)

## Como contribuir

O trabalho sai de uma branch própria e entra por PR na `dev`. A `main` guarda as versões publicadas.

### Console do servidor

O navegador abre `/api/v1/servers/{serverId}/console` em ws ou wss na origem do painel. O servidor standalone do Next encaminha o Upgrade pela mesma regra de `src/proxy.ts` usada no HTTP, para `JAMALIA_API_URL`. A API precisa validar a origem do painel e a sessão antes de aceitar.
