# Jamalia Cloud

Painel para gerenciar servidores de jogos, com revisões, ambientes, logs, editor de arquivos e monitoramento de longo prazo em um só lugar.

**Situação:** etapa 1 em construção. Já sobem o banco e a API, com o login do dono.

## Estrutura

| Pasta | O que tem |
|---|---|
| `apps/api` | API em Node.js + TypeScript (Fastify, Drizzle e PostgreSQL) |
| `apps/web` | Telas em Next.js (próximos PRs) |
| `docs` | Requisitos e documentação |
| `scripts` | `ci-local.sh`, que roda formatação, tipos, build e testes |

## Subir local no WSL

Precisa de Ubuntu no WSL com Docker e Docker Compose. Os comandos rodam na pasta do repositório.

1. Crie o `.env` com senhas novas (ele nunca vai para o git):

   ```bash
   cp .env.example .env
   sed -i "s/^JAMALIA_DB_PASSWORD=.*/JAMALIA_DB_PASSWORD=$(openssl rand -hex 24)/" .env
   sed -i "s/^JAMALIA_SETUP_TOKEN=.*/JAMALIA_SETUP_TOKEN=$(openssl rand -hex 24)/" .env
   sed -i "s/^JAMALIA_SECRET_KEY=.*/JAMALIA_SECRET_KEY=$(openssl rand -hex 32)/" .env
   ```

2. Suba o banco e a API. As portas ficam no `.env` (API na 8130 e banco na 5440, só nesta máquina):

   ```bash
   docker compose up -d --build
   curl http://localhost:8130/api/v1/health   # {"status":"ok"}
   ```

3. Crie a conta do dono, uma única vez. O código de instalação está no `.env`:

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
  -e "s/^JAMALIA_API_PORT=.*/JAMALIA_API_PORT=8131/" -e "s/^JAMALIA_DB_PORT=.*/JAMALIA_DB_PORT=5441/" .env
```

## Desenvolvimento

```bash
mise install          # Node e pnpm nas versões do mise.toml
pnpm install
./scripts/ci-local.sh # sobe um PostgreSQL temporário, roda tudo e apaga só ele no final
```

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

## Como contribuir

O trabalho sai de uma branch própria e entra por PR na `dev`. A `main` guarda as versões publicadas.
