# Jamalia Cloud

Painel para gerenciar servidores de jogos, com revisões, ambientes, logs, editor de arquivos e monitoramento de longo prazo em um só lugar.

**Situação:** etapa 1 em construção. Já sobem o banco, a API com o login do dono e o painel web. Máquinas e servidores usam a API real: criar, aceitar a EULA, ligar, console, arquivos e jogadores.

## Estrutura

| Pasta | O que tem |
|---|---|
| `apps/api` | API em Node.js + TypeScript (Fastify, Drizzle e PostgreSQL) |
| `apps/web` | Painel em Next.js + TypeScript (telas da etapa 1) |
| `docs` | Requisitos e documentação |
| `scripts` | `jamalia.sh` (instala e opera o sistema), `ci-local.sh` (formatação, tipos, build e testes) e `e2e-web.sh` (testes do painel no navegador) |

## Instalar com o script

Numa máquina Linux (ou Ubuntu no WSL) com Docker e Docker Compose v2, na pasta do repositório:

1. Confira a máquina sem instalar nada. O script olha Docker, Compose, memória livre (3 GiB), disco (10 GiB) e as portas, e diz o que falta:

   ```bash
   scripts/jamalia.sh verificar
   ```

2. Instale. O script cria o `.env` com senhas e chaves novas (só o seu usuário lê, e elas não aparecem na tela) e sobe banco, API e painel:

   ```bash
   scripts/jamalia.sh instalar
   ```

   Guarde uma cópia da `JAMALIA_SECRET_KEY` do `.env` fora da máquina. Sem a chave original, o painel não fala mais com as máquinas e é preciso cadastrá-las de novo.

3. Abra o painel (http://localhost:8120) e crie a conta do dono com o código de instalação: `grep ^JAMALIA_SETUP_TOKEN= .env | cut -d= -f2`.

4. Ligue esta máquina ao painel. O script pede a senha do dono sem mostrar, cadastra a máquina, salva o `config.yml` na pasta do Wings e sobe o Wings:

   ```bash
   scripts/jamalia.sh wings --usuario dono --endereco IP-DA-MAQUINA
   ```

   O `--endereco` é o IP que os jogadores usam para entrar (padrão: 127.0.0.1, só esta máquina). Se instalou com outro `--env`, repita o mesmo `--env` aqui. Com `JAMALIA_GAME_BIND_IP=127.0.0.1` no `.env`, o Wings 1.0.0 publica a porta do jogo no endereço interno da rede do Docker (por exemplo, `172.30.0.1`), e não em `127.0.0.1`: também só esta máquina entra, mas por esse endereço. O nome do container de cada jogo é o id do servidor, sem o prefixo; o script acha os jogos pelas labels.

Depois: `scripts/jamalia.sh subir`, `descer` e `estado` (os três enxergam os servidores de jogo pela label da instalação). Para remover: `scripts/jamalia.sh desinstalar` remove containers, redes e imagens desta instalação e guarda banco, mundos salvos e `.env`. Com `--apagar-dados`, apaga também esses dados; a pasta do Wings só sai se for a gravada no `.env` e tiver a marca `.jamalia-instalacao` criada pelo `instalar`. As imagens do Wings, do Java dos jogos e do banco ficam no Docker (cerca de 1 GB), porque outras instalações podem usá-las. Rodar o `instalar` de novo depois de um `desinstalar` sem `--apagar-dados` religa o Wings junto.

- **Prefixo e portas:** `scripts/jamalia.sh instalar --prefixo teste --porta-web 18120 --porta-api 18130 --porta-banco 15440 --porta-wings 18140 --porta-sftp 12022 --env .env.teste` cria uma segunda instalação ao lado da primeira. Use o mesmo `--env` nos outros comandos. Veja todas as opções com `scripts/jamalia.sh --help`.
- **O que o script toca:** só o que leva as duas labels desta instalação (`io.jamalia.managed=true` e `io.jamalia.instance=<prefixo>`). Ele nunca roda `prune` e não mexe em outros projetos.
- **Rede:** o script não abre portas no roteador nem no firewall. Isso fica com você.
- **sudo:** o script não usa. Quando falta algo que pede sudo (por exemplo, acesso ao Docker), ele para e mostra o comando para o dono da máquina rodar.
- **Wings em outra máquina:** precisa do painel em HTTPS na rede local (abaixo).

### HTTPS na rede local e Wings em outra máquina

Sem domínio e sem serviço pago: o script cria uma CA (autoridade certificadora) só desta instalação e assina com ela o certificado do painel e o do Wings de cada outra máquina. Um Traefik na frente do painel atende em HTTPS; o painel local em `http://localhost:8120` continua igual.

1. Na máquina do painel, instale com o IP dela na rede (ou um nome com ponto que aponte para ela):

   ```bash
   scripts/jamalia.sh instalar --https 192.168.0.10
   ```

   O painel abre em `https://192.168.0.10:8443` (troque a porta com `--porta-https N`). A CA fica em `~/<prefixo>-tls`, fora do repositório: a pasta só o seu usuário abre e a chave `ca.key` nunca aparece na tela nem sai dali. Rodar de novo com outro endereço gera um certificado novo do painel com a mesma CA; o Wings de outras máquinas precisa ser cadastrado de novo.

2. Cadastre a outra máquina pelo IP dela na rede. O painel só aceita IP de rede local (10.x, 172.16 a 172.31 e 192.168.x) ou nome com ponto que aponte só para um deles:

   ```bash
   scripts/jamalia.sh wings --usuario dono --remoto 192.168.0.20
   ```

   O script monta a pasta `~/<prefixo>-tls/wings-192.168.0.20` com o `config.yml` (tem o token da máquina), o certificado da CA (`ca.crt`, nunca a chave) e o certificado e a chave do Wings para esse IP. Use `--pasta-wings` e `--porta-wings` se a outra máquina usar pasta ou porta diferentes.

3. Leve a pasta para a outra máquina por um meio seguro (por exemplo, `scp -rp`) e, lá, com o repositório:

   ```bash
   scripts/jamalia.sh wings --config ~/wings-192.168.0.20/config.yml
   ```

   O script confere se alcança o painel pelo HTTPS confiando só na CA da instalação (a checagem de certificado nunca é desligada), copia certificado e chave para a pasta do Wings e sobe só o Wings, com a porta dele aberta para a rede (`JAMALIA_WINGS_BIND_IP`) e o SFTP só nela. Depois apague as cópias da pasta que sobrarem pelo caminho.

Para o navegador confiar no painel, importe o `ca.crt` como autoridade confiável no sistema ou no navegador. O script não faz isso, porque pede administrador. Também não abre portas: a 8443 na máquina do painel e a porta do Wings na outra precisam estar liberadas no firewall da rede local. No WSL, as portas só chegam à rede com o modo de rede espelhado ou um encaminhamento de portas do Windows, os dois feitos pelo dono da máquina.

## Subir local no WSL (sem o script)

Precisa de Ubuntu no WSL com Docker e Docker Compose. Os comandos rodam na pasta do repositório. Prefira o [script](#instalar-com-o-script): ele faz estes passos e confere a máquina antes.

1. Crie o `.env` com senhas novas (ele nunca vai para o git). Se já existe um `.env` nesta pasta, pule este passo: criar de novo troca as chaves e o painel perde o acesso ao banco e às máquinas.

   ```bash
   if [ -e .env ]; then echo "Já existe um .env aqui: pule este passo."; else
     cp .env.example .env && chmod 600 .env
     sed -i "s/^JAMALIA_DB_PASSWORD=.*/JAMALIA_DB_PASSWORD=$(openssl rand -hex 24)/" .env
     sed -i "s/^JAMALIA_SETUP_TOKEN=.*/JAMALIA_SETUP_TOKEN=$(openssl rand -hex 24)/" .env
     sed -i "s/^JAMALIA_SECRET_KEY=.*/JAMALIA_SECRET_KEY=$(openssl rand -hex 32)/" .env
   fi
   ```

   Se esta máquina já tem outra instalação do Jamalia (de outra pasta ou de outro `.env`), troque antes o prefixo e as portas, como em [Segunda instalação](#segunda-instalação-na-mesma-máquina) abaixo. Com o mesmo prefixo, o `docker compose up` toma os containers e o banco da outra. O `scripts/jamalia.sh instalar` confere isso e para com um aviso, mesmo com um `.env` feito à mão.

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

### Segunda instalação na mesma máquina

Para testar sem derrubar a principal, use outra pasta e, no `.env` dela, mude o prefixo e as portas. Exemplo:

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
   mkdir -m 700 "$DIR"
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
