---
name: Jamalia Cloud
description: Painel claro e direto para cuidar de máquinas e servidores de jogo.
colors:
  canvas: "oklch(0.982 0.004 250)"
  surface: "oklch(1 0 0)"
  rail: "oklch(0.962 0.007 250)"
  line: "oklch(0.9 0.009 250)"
  line-strong: "oklch(0.82 0.012 250)"
  ink: "oklch(0.25 0.02 262)"
  ink-2: "oklch(0.46 0.02 262)"
  ink-3: "oklch(0.58 0.015 262)"
  accent: "oklch(0.5 0.17 263)"
  accent-soft: "oklch(0.95 0.03 263)"
  ok: "oklch(0.56 0.14 152)"
  busy: "oklch(0.7 0.15 72)"
  danger: "oklch(0.55 0.2 27)"
  idle: "oklch(0.66 0.01 262)"
typography:
  headline:
    fontFamily: "ui-sans-serif, system-ui, Segoe UI, Roboto, sans-serif"
    fontSize: 1.5rem
    fontWeight: 600
  title:
    fontFamily: "ui-sans-serif, system-ui, Segoe UI, Roboto, sans-serif"
    fontSize: 1rem
    fontWeight: 600
  body:
    fontFamily: "ui-sans-serif, system-ui, Segoe UI, Roboto, sans-serif"
    fontSize: 0.875rem
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "ui-sans-serif, system-ui, Segoe UI, Roboto, sans-serif"
    fontSize: 0.8125rem
    fontWeight: 500
  mono:
    fontFamily: "ui-monospace, Cascadia Mono, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: 0.875rem
rounded:
  md: 6px
  lg: 10px
spacing:
  "1": 4px
  "2": 8px
  "3": 12px
  "4": 16px
  "5": 24px
  "6": 32px
  "7": 48px
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.surface}"
    rounded: "{rounded.md}"
    height: 36px
  button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: 36px
  button-danger:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.surface}"
    rounded: "{rounded.md}"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: 38px
  panel:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
---

# Design System: Jamalia Cloud

Os tokens moram em `apps/web/src/app/globals.css`. Este arquivo explica como usar.

## Overview

**A sala de máquinas arrumada.** Tela clara, calma e técnica na medida certa: o que importa é o estado de cada máquina e servidor e a próxima ação. Inspiração de clima: consoles de nuvem limpos como o Cloud Run. Anti-referências: painéis de jogo escuros e cheios de neon, e qualquer visual do Pterodactyl ou do Pelican.

## Colors

### Primary
- **Índigo de ação** (`accent`): botão principal, item ativo do menu, links, foco. Uma ação principal por tela.

### Neutral
- **Canvas** fundo das páginas, **Surface** painéis e tabelas, **Rail** menu lateral.
- **Ink / Ink-2 / Ink-3**: texto principal, secundário e de apoio.
- **Line / Line-strong**: bordas de painéis e campos.

### Named Rules
**The Estado Rule.** Estado usa sempre ponto + palavra: verde `ok` (Ligado, Respondendo), âmbar `busy` com pulso (Instalando, Ligando, Desligando), cinza `idle` sem pulso (Desligado, Aguardando EULA), vermelho `danger` (Sem resposta, Falha). Cor nunca aparece sozinha.

**The Perigo Rule.** Vermelho só para apagar e falhas. Apagar abre um diálogo que pede o nome digitado (G-06).

## Typography

Fonte do sistema (sem download). Monoespaçada para endereços, IPs, portas e códigos.

### Hierarchy
- **Headline** (600, 1.5rem, 1.25): título da página.
- **Title** (600, 1rem): título de painel.
- **Body** (400, 0.875rem, 1.5): texto e tabelas.
- **Label** (500, 0.8125rem): rótulos, cabeçalhos de tabela, estado.

## Layout

Barra superior de 56 px, menu lateral de 220 px e conteúdo com respiro de 32 px. Espaços em passos de 4 px (`--space-1` a `--space-7`). Até 760 px o menu vira uma linha embaixo da barra e as tabelas viram blocos com "rótulo: valor".

## Elevation & Depth

Plano: profundidade por tom (canvas, surface, rail) e bordas de 1 px. Sombra (`--shadow`) só no cartão de entrar e em diálogos.

## Shapes

Cantos de 6 px em botões e campos, 10 px em painéis e diálogos, pílula no estado.

## Components

- **Botão**: principal (índigo), comum (branco com borda), perigo (vermelho) e perigo discreto (texto vermelho com borda). Altura 36 px, ícone de 16 px à esquerda.
- **Campo**: rótulo em cima, dica embaixo em `ink-2`, erro em aviso vermelho com ícone.
- **Aviso** (`.notice`): informação em índigo claro, erro em vermelho claro, sempre com ícone.
- **Tabela**: cabeçalho discreto, linhas com borda fina, nome em negrito com detalhe abaixo.
- **Estado** (`.status`): pílula com ponto, ver The Estado Rule.
- **Diálogo de apagar**: título com pergunta, consequência em uma frase, campo para digitar o nome, Cancelar e Apagar.
- **Diálogo da EULA**: mesmo diálogo, sem campo. Título com pergunta, link para a EULA, o que acontece ao aceitar, Agora não e Aceito e quero ligar (botão principal índigo).

## Do's and Don'ts

- Faça: uma ação principal por tela; estado com palavra; texto curto em português simples.
- Faça: endereço de jogo em mono com botão Copiar.
- Não faça: tema escuro neon, gradientes, cartões com sombra pesada, ícones decorativos.
- Não faça: marcar a EULA pelo dono ou apagar sem confirmação escrita.

## Dentro do servidor

O caminho e o estado ficam acima da navegação local. A seção atual tem texto e sublinhado índigo. O console usa o fundo canvas e a fonte mono para horários e mensagens, com o comando abaixo. Se a pessoa subir para ler o histórico, a chegada de mensagens respeita a posição de leitura.

Em Arquivos, pastas vêm primeiro. A linha inteira identifica o item pelo nome e pelo ícone. Baixar fica separado de abrir. O editor usa fonte mono, o caminho atual e ações explícitas de salvar e voltar.

Criar servidor mostra o endereço real que os amigos vão usar (endereço da máquina e porta), em mono, e a caixa da EULA sempre desmarcada. Sem o aceite, o servidor é instalado e fica Aguardando EULA: a página dele mostra um aviso índigo com Ler e aceitar e abre o diálogo da EULA uma vez, e de novo no botão Ligar.

Em Jogadores, o estado da lista aparece por escrito ao lado do título. O formulário fica acima dos nomes. Remover pede confirmação na própria linha e mantém o nome visível.

Configurações salva só um rascunho. Enquanto houver rascunho, um aviso índigo diz quando foi salvo, por quem e quantas mudanças tem, com Descartar e Publicar (a ação principal). Senhas do `server.properties` nunca aparecem: o campo fica vazio, do tipo senha, com "Senha guardada".

Publicar e Voltar para uma revisão usam o mesmo diálogo largo: tabela O que muda, Antes e Depois, aviso índigo quando o servidor reinicia ou reinstala, e confirmação extra para versão mais antiga. Senha aparece só como nova, trocada ou apagada.

Em Revisões, a tabela mostra número, data, autor e o que mudou; a revisão que está na máquina leva o selo No servidor. Ver abre a configuração numa linha logo abaixo da revisão clicada, na mesma cor de destaque, e vira Fechar; só uma fica aberta por vez e a página rola só o necessário para ela aparecer; quando a linha e a configuração não cabem juntas, mas a linha e o título da configuração cabem, a linha sobe para logo abaixo da barra do topo; quando nem a linha e o título da configuração cabem juntos (resumo com muitos nomes), o Fechar vai para logo abaixo da barra, com o título também à vista; se nem os dois cabem juntos, só o título vai para logo abaixo da barra e o Fechar fica acima, na linha. Com movimento reduzido, a página pula sem animação. Ver e Fechar têm a mesma largura, com respiro lateral de 12 px para o botão caber inteiro a partir de 761 px, e nomes longos de chave quebram linha: abrir nunca alarga a página. Revisão publicada que não chegou à máquina vira aviso vermelho com Aplicar de novo. No editor de arquivos, o `server.properties` abre só para leitura, com link para Configurações.

## Máquinas

O detalhe repete o padrão do servidor: caminho, título com estado e painel de detalhes. Depois do cadastro, a tela vira uma lista numerada de passos, com o comando em mono num chip canvas. Baixar o `config.yml` é um botão; o arquivo nunca aparece na tela.

## Backups

Aba própria dentro do servidor, depois de Revisões. O texto de cima diz em que pasta da máquina eles ficam (em mono) e quantos de cada tipo ficam. Fazer backup agora é a ação principal, com uma nota opcional ao lado; enquanto uma cópia corre, o botão vira Fazendo backup… e fica travado, porque é um por vez. A tabela vem do mais novo para o mais antigo: data em negrito com a nota abaixo, revisão com a versão do Minecraft abaixo, tipo (Diário, Diário e semanal, Antes de publicar, Antes de voltar, Manual), tamanho e estado pela The Estado Rule (Copiando e Restaurando em âmbar, Pronto em verde, Falhou em vermelho com o motivo abaixo). A lista se atualiza sozinha: a cada 3 s enquanto algo corre, a cada 30 s no resto.

Restaurar e Apagar ficam no fim de cada linha, na mesma janela de confirmação com o nome do servidor (`ConfirmarNome`): o botão só libera quando o nome digitado confere, e o erro da API aparece dentro da janela, sem perder o que foi digitado. Apagar é o único em vermelho (The Perigo Rule); Restaurar usa o botão principal, porque troca o mundo mas não some com o backup. Restaurar só aparece em backup Pronto e trava enquanto outra restauração corre; Apagar trava enquanto o backup copia ou restaura. A janela diz a consequência em uma frase: o que foi criado depois some, o servidor desliga e fica desligado no fim. Quando a restauração termina, o aviso diz que o servidor ficou desligado e traz Ligar o servidor ao lado. Backup de outra versão do jogo não restaura: o aviso diz para qual revisão voltar e traz Abrir Revisões.

Em Revisões, a janela de voltar avisa que o painel guarda antes um backup do mundo de agora. Se a revisão de destino tem backups prontos, logo abaixo do aviso da volta aparece a caixa "Restaurar também um backup?", no meio da página e sem travar o resto dela (a pergunta é opcional, então não vira janela), com os backups dela numa lista de escolha (como a escolha de máquina em Criar servidor: data em negrito, tipo, tamanho e nota abaixo, o mais novo já marcado, a lista rola dentro da caixa quando é longa) e o nome do servidor para confirmar. Agora não é uma resposta válida e deixa o mundo como está; a volta das configurações já foi feita. Restaurar mostra um aviso com Abrir Backups, onde a restauração segue até o fim.
