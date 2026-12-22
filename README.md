# Jamalia Cloud

Painel para gerenciar servidores de jogos, com revisões, ambientes, logs, editor de arquivos e monitoramento de longo prazo em um só lugar.

**Situação:** etapa 1 em construção. Já sobem o banco, a API com o login do dono e o painel web. Máquinas e servidores ainda são simulados no navegador, até a API ter essas rotas.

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

O painel repassa `/api/v1/*` para a API: navegador e API ficam no mesmo endereço e o cookie de sessão funciona sem CORS. Com `JAMALIA_WEB_SIMULADO=false` no `.env` (ou `NEXT_PUBLIC_JAMALIA_SIMULADO=false` fora do Docker), máquinas e servidores passam a usar as rotas reais da API.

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

O navegador abre `/api/v1/servers/{serverId}/console` em ws ou wss na origem do painel. O servidor standalone do Next encaminha o Upgrade pela mesma regra de `src/proxy.ts` usada no HTTP, para `JAMALIA_API_URL`. A API precisa validar a origem do painel e a sessão antes de aceitar. O modo padrão simula o canal no navegador. Para testar a rota com uma API compatível, gere o build com `NEXT_PUBLIC_JAMALIA_SIMULADO=false`.
