# Jamalia Cloud: requisitos iniciais

Versão 0.1, 20/12/2026. Escrito por Sander a partir da entrevista com o heiwa.

Itens marcados com **[proposta]** são sugestões minhas que o heiwa ainda não confirmou. O resto veio das respostas dele.

## 1. O que é

O Jamalia Cloud é um painel para gerenciar servidores de jogos, com uma experiência parecida com a do Google Cloud Run: revisões, ambientes, logs, editor de arquivos e monitoramento de longo prazo em um só lugar.

- **Tipo de projeto:** pessoal e de portfólio.
- **Primeiro usuário:** o próprio heiwa. Os amigos só jogam.
- **Primeiro marco:** um servidor de Minecraft jogável.

### O que significa "referência" aqui

| Peça | De onde vem |
|---|---|
| Painel (telas, API e banco) | Escrito do zero. Nenhum código dos painéis Pterodactyl ou Pelican |
| Funcionalidades | Inspiradas no Pterodactyl e no Pelican |
| Wings, o programa que controla os jogos em cada servidor | Usado pronto, na versão do Pelican. Tem licença MIT e pode ser alterado se faltar algo |

## 2. O diferencial

Pterodactyl e Pelican já criam servidores, abrem o console e fazem backups. O Jamalia Cloud acrescenta:

1. **Revisões:** cada publicação guarda as configurações do servidor no git e permite voltar atrás.
2. **Ambientes:** testar uma mudança em uma cópia e promovê-la para a produção.
3. **Backups ligados às revisões:** cada backup do mundo mostra em qual revisão foi feito.
4. **Ferramentas integradas:** VS Code no navegador, Gitea, Prometheus e Grafana.

Na pesquisa inicial apareceram peças soltas para o Pterodactyl, como extensão do VS Code e exportador para Prometheus, mas nenhuma solução com revisões e ambientes. A busca não cobriu todos os painéis do mercado.

## 3. Palavras usadas neste documento

| Palavra | Significado |
|---|---|
| Servidor de jogo | Um Minecraft criado pelo painel |
| Máquina | Um computador Linux com o Wings instalado |
| Ambiente | Uma versão do servidor de jogo: `main` (produção) ou uma cópia para teste |
| Rascunho | Mudanças salvas, mas ainda não publicadas |
| Revisão | Uma foto das configurações, criada ao publicar |
| Promover | Levar uma revisão de um ambiente para a produção |
| Backup | Uma cópia do mundo, guardada fora do git |

## 4. Como as peças se encaixam

```mermaid
flowchart TD
    H[heiwa no navegador] --> P[Painel Jamalia]
    P --> DB[(PostgreSQL)]
    P --> G[Gitea: revisões]
    P --> M[Prometheus e Grafana]
    P <--> W1[Wings na máquina 1]
    P <--> W2[Wings na máquina 2]
    W1 --> S1[Minecraft main]
    W1 --> S2[Minecraft teste]
    W2 --> S3[Outro servidor]
    A[Amigos] -- IP e porta --> S1
```

**Tecnologias:** TypeScript em tudo, com Next.js nas telas, Node.js na API e PostgreSQL como banco.

## 5. Requisitos por etapa

### Etapa 1: jogável

| Código | Requisito |
|---|---|
| E1-01 | Um script instala o sistema completo em uma máquina Linux com Docker e Docker Compose. |
| E1-02 | O mesmo script instala só o Wings em outra máquina e a conecta ao painel. |
| E1-03 | O script confere Docker, memória, disco e portas antes de instalar e explica o que falta. **[proposta]** |
| E1-04 | O script gera senhas próprias em cada instalação; nenhuma senha vem pronta no código. **[proposta]** |
| E1-05 | O dono entra no painel com login e senha. |
| E1-06 | O painel lista as máquinas conectadas e mostra se cada uma responde. |
| E1-07 | O dono cria um servidor de Minecraft Java com Paper, escolhendo máquina, nome, versão, memória e porta. |
| E1-08 | Só o dono aceita a licença de uso (EULA) do Minecraft; o painel nunca aceita por ele. O servidor pode ser criado sem o aceite: fica em "Aguardando EULA" e só liga depois que o dono aceitar. |
| E1-09 | O dono liga, desliga e reinicia o servidor. |
| E1-10 | O console mostra as mensagens ao vivo e aceita comandos do jogo. |
| E1-11 | O dono vê, edita, envia e baixa arquivos do servidor. |
| E1-12 | Os amigos entram pelo IP fixo e pela porta, sem proxy nem VPN. |
| E1-13 | A lista de jogadores permitidos vem ligada e é editada no painel. **[proposta]** |

O script serve **só para instalar**. Subir e descer o sistema fica com o Docker Compose, e os comandos do jogo ficam com o próprio jogo.

**Pronto quando:** em um Linux limpo, o script instala tudo, o heiwa cria um servidor pelo painel, um amigo entra de outra casa e os dois jogam. Uma segunda máquina com Wings aparece no painel e também roda um servidor. **[proposta: segunda máquina já nesta etapa]**

### Etapa 2: revisões, backups, plugins e mods

| Código | Requisito |
|---|---|
| E2-01 | Salvar uma configuração cria um rascunho e não altera o servidor. |
| E2-02 | "Publicar" mostra as diferenças, cria a revisão e reinicia o servidor se for preciso. |
| E2-03 | Uma revisão guarda configurações, versão do jogo, limites de memória e a lista de plugins e mods. |
| E2-04 | O dono volta para qualquer revisão anterior. Antes disso, o sistema faz um backup do mundo. |
| E2-05 | Voltar uma revisão não muda o mundo. O painel pergunta se o dono também quer restaurar um backup. |
| E2-06 | O backup do mundo fica fora do git, com a etiqueta da revisão em que foi feito. |
| E2-07 | Há backup automático todo dia e antes de cada publicação. Ficam os 7 últimos diários, 4 semanais e 10 de publicação. |
| E2-08 | Backup manual só sai quando o dono apaga. |
| E2-09 | O dono escolhe a pasta dos backups. No PC do heiwa, ela fica no disco D:. |
| E2-10 | O dono busca, instala, atualiza e remove plugins e mods pelo painel. |
| E2-11 | A busca usa Modrinth e Hangar e mostra só o que serve para a versão do servidor. **[proposta]** |
| E2-12 | O git guarda a lista de plugins e mods com nome, versão e código de verificação. Os arquivos ficam no armazenamento do painel. |
| E2-13 | Instalar ou remover um plugin ou mod entra no rascunho e vale depois de publicar. **[proposta]** |
| E2-14 | Senhas ficam em um cofre do painel, separadas por ambiente, e nunca vão para o git. |
| E2-15 | O painel também cria servidores Fabric, para usar mods. |
| E2-16 | O git roda localmente no Gitea. Depois, o dono poderá ligar a conta do GitHub ou outro serviço de git. |

**Pronto quando:** o heiwa instala um plugin pelo painel, publica, quebra o servidor de propósito, volta para a revisão anterior e o mundo continua intacto.

### Etapa 3: ambientes e editor

| Código | Requisito |
|---|---|
| E3-01 | Todo servidor nasce com o ambiente `main`, que é a produção. |
| E3-02 | O dono cria outro ambiente a partir do `main`, com uma cópia do mundo e porta própria. |
| E3-03 | Cada ambiente tem seu próprio histórico de revisões. |
| E3-04 | Qualquer revisão pode ser promovida para a produção. |
| E3-05 | A promoção leva configurações, plugins e mods, nunca o mundo de teste. |
| E3-06 | Se o `main` mudou durante o teste, o painel mostra as diferenças e o dono decide os conflitos. |
| E3-07 | O dono abre os arquivos no VS Code pelo navegador (code-server), ligado só durante o uso. |

**Pronto quando:** o heiwa testa um mod em um ambiente separado, promove para a produção com poucos cliques e os amigos jogam com a mudança.

### Etapa 4: monitoramento

| Código | Requisito |
|---|---|
| E4-01 | O sistema mede processador, memória, disco, rede, jogadores e desempenho do jogo. |
| E4-02 | As métricas ficam guardadas por 90 dias no Prometheus. |
| E4-03 | Os gráficos aparecem no painel, e o Grafana fica disponível para análises próprias. |
| E4-04 | Os logs ficam guardados por 30 dias, com busca por texto e período. |
| E4-05 | Os gráficos marcam o momento de cada publicação, para ligar uma piora à revisão. **[proposta]** |

**Pronto quando:** o heiwa compara o desempenho de duas revisões e encontra um erro antigo nos logs pelo painel.

## 6. Regras para o sistema inteiro

| Código | Regra |
|---|---|
| G-01 | Roda só em Linux com Docker e Docker Compose. No PC do heiwa, roda no Linux do WSL. |
| G-02 | Um painel controla várias máquinas, cada uma com seu Wings. |
| G-03 | O sistema só mexe no que ele criou no Docker e nunca faz limpeza geral, porque a máquina pode ter outros projetos. |
| G-04 | Todas as portas são configuráveis. |
| G-05 | Cada servidor de jogo tem limite de memória. |
| G-06 | Apagar servidor, mundo ou backup exige confirmação. |
| G-07 | Telas em português do Brasil, com palavras simples. |
| G-08 | Na internet fica aberta só a porta do jogo. Painel, banco, Gitea, Prometheus e Grafana não ficam expostos. **[proposta]** |
| G-09 | O Wings fica em uma versão fixa, atualizada depois de ler os avisos de segurança. |

## 7. Fora da primeira versão

- Contas para amigos usarem o painel
- Cobrança, planos e clientes
- Outros jogos e Minecraft Bedrock
- Coder
- Windows e Mac sem Linux

## 8. Referência de funcionalidades

| Funcionalidade | Pterodactyl ou Pelican | Jamalia Cloud |
|---|---|---|
| Criar, ligar e desligar servidores | ✓ | Etapa 1 |
| Console e arquivos | ✓ | Etapa 1 |
| Várias máquinas | ✓ | Etapa 1 |
| Backups | ✓ | Etapa 2, ligados às revisões |
| Plugins e mods pelo painel | não conferido | Etapa 2 |
| Revisões com volta atrás | não encontrado | Etapa 2 |
| Ambientes e promoção | não encontrado | Etapa 3 |
| Métricas por 90 dias | com peças de terceiros | Etapa 4 |
| Tarefas agendadas livres | ✓ | Depois |
| Banco de dados para plugins | ✓ | Depois |
| Permissões por cargo | Pelican | Depois |

## 9. O que o time técnico precisa saber

**Conferido no código do Wings do Pelican em 20/12/2026 (só leitura, ainda não executado):**

- O Wings busca no painel a lista de servidores, as configurações e o script de instalação. Também avisa o painel sobre estado, backups, atividade e acessos SFTP. A API precisa oferecer essas rotas.
- Ele já oferece ligar e desligar, console, arquivos, logs, SFTP, backups e uso da máquina.
- Ele não tem métricas para Prometheus, revisões em git nem contagem de jogadores. Isso fica com o painel.
- Ao reiniciar, ele se reconecta aos jogos que continuam ligados.
- Ele precisa de acesso ao Docker, o que dá controle amplo sobre a máquina.

**Plugins e mods (testado em 20/12/2026):** Modrinth e Hangar responderam a consultas sem chave. O Modrinth devolve os códigos de verificação dos arquivos, limita a 300 consultas por minuto e exige que o programa se identifique. O CurseForge exige chave e tem regras restritivas, por isso ficou fora.

## 10. Riscos

| Risco | Como tratar |
|---|---|
| O WSL está em um modo de rede que não recebe conexões de outros computadores | Antes do teste com amigos, ajustar a rede do WSL, o firewall do Windows e a porta no roteador. O heiwa aprova e aplica |
| O IP da casa fica visível para quem joga | Lista de jogadores permitidos, conta original obrigatória e só a porta do jogo aberta |
| Falhas de segurança no Wings (em 2026, o do Pterodactyl teve uma que expunha a chave da máquina) | Conferir se a versão escolhida do Pelican está corrigida |
| Backup feito com o mundo sendo gravado pode sair incompleto | Pausar a gravação do jogo durante a cópia e testar a restauração |
| Arquivos de configuração do jogo podem conter senhas | Trocar a senha por uma referência ao cofre antes de gravar no git |
| Versões do Minecraft pedem versões diferentes de Java | O painel escolhe a versão certa em cada caso |
| Ambiente de teste dobra o uso de memória e disco | Mostrar o consumo antes de criar e deixar o teste desligado quando não usado |

## 11. Decisões técnicas em aberto

Nenhuma impede o começo da etapa 1.

1. **Máquinas em redes diferentes:** o painel precisará de um endereço com conexão segura (HTTPS). Na mesma rede, isso pode esperar.
2. **Onde roda o code-server** quando os arquivos estão em outra máquina (etapa 3).
3. **Onde guardar os logs por 30 dias,** já que o Prometheus guarda só números (etapa 4).

## 12. Repositório

- Nome: `jamalia-cloud`, novo, na conta do heiwa. Os repositórios antigos não serão alterados.
- Privado até a etapa 1 funcionar; depois, público, com licença MIT.
- Trabalho em branch própria e PR para a `dev`. O Revisor aprova, e o Release faz o merge. Publicar na `main` depende do ok do heiwa.
