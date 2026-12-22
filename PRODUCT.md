# Product

Resumo para quem desenha e escreve telas do Jamalia Cloud. Fonte: `docs/requisitos-iniciais.md` (versão 0.1, 20/12/2026). Itens com **[proposta]** ainda não foram confirmados pelo heiwa.

## Platform

Web. Painel em Next.js (`apps/web`), usado no navegador do computador e do celular.

## Stack

Next.js com App Router e TypeScript, CSS próprio com tokens (sem biblioteca de componentes), ícones lucide-react. API em Fastify (`apps/api`). Testes de ponta a ponta com Playwright.

## Users

O dono: o heiwa, que instala o painel e cuida das máquinas e dos servidores. Os amigos só jogam e nunca entram no painel. Uso típico: à noite ou no fim de semana, do computador de casa ou do celular, para criar, ligar e acompanhar um servidor.

## Product Purpose

Gerenciar servidores de jogos, começando por um Minecraft jogável. Diferencial planejado: revisões, ambientes, backups ligados às revisões e ferramentas integradas (VS Code no navegador, Gitea, Prometheus, Grafana).

## Positioning

Experiência parecida com a do Google Cloud Run: limpa e direta, uma coisa por tela, estado sempre visível. Escrito do zero: nenhum código ou visual dos painéis Pterodactyl ou Pelican.

## Operating Context

Projeto pessoal e de portfólio. Um único dono por instalação. O painel fica só em 127.0.0.1 da máquina; na internet só abre a porta do jogo.

## Capabilities and Constraints

- Etapa 1: login do dono, lista de máquinas, criar servidor Minecraft Java (Paper), ligar, desligar e reiniciar.
- A caixa de aceite da EULA do Minecraft é sempre marcada pelo dono, nunca pelo painel.
- Toda ação de apagar pede confirmação escrita (G-06).

## Brand Commitments

- Português do Brasil, palavras simples, sem jargão de servidor quando existe palavra comum ("Ligar", não "Start").
- Nome do produto: Jamalia Cloud.

## Evidence on Hand

Requisitos e contrato da API (`docs/api/openapi.yaml`). Ainda não há marca, logo oficial nem site. **[proposta]** O símbolo de três barras do painel é provisório.

## Product Principles

1. Estado primeiro: cada máquina e servidor mostra o estado atual em palavra e cor, nunca só cor.
2. Uma ação principal por tela.
3. Ações perigosas são explícitas, nunca escondidas nem automáticas.
4. Dizer o que fazer em seguida (endereço para jogar, porta do roteador, código de instalação).

## Accessibility & Inclusion

WCAG AA: contraste 4,5:1 no texto, foco visível, tudo usável pelo teclado, respeito a "reduzir movimento", alvos de toque de pelo menos 24 px.
