# Jamalia Cloud

Painel para gerenciar servidores de jogos, com revisões, ambientes, logs, editor de arquivos e monitoramento de longo prazo em um só lugar.

**Situação:** definição de requisitos. Ainda não há código para instalar.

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
