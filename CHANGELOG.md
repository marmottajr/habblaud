# Novidades

O que entrou em cada versão do Habblaud. Cada versão tem a sua seção aqui, e o texto dela vira as notas da
[release no GitHub](https://github.com/marmottajr/habblaud/releases) (`npm run release`), que o Habblaud abre em
**Configurações › Sobre › Ver o que mudou**.

O formato segue o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/), e os números seguem o
[versionamento semântico](https://semver.org/lang/pt-BR/): correção sobe o último número (0.2.**1**), novidade sobe o
do meio (0.**3**.0).

## [Não lançado]

### Corrigido

- **Botão de notificações no aparelho** corrigido para manter o foco do teclado no interruptor durante a atualização e removidas frases e traduções que estavam sem uso. Contribuição de @edu-lara (#346)

## [1.3.0] - 2027-01-01

### Adicionado

- **API de mensagens:** um cliente pode informar em `POST /api/messages` a conversa que tinha na tela
  (`expectedSessionId`); se o agente já trocou de conversa, o Habblaud recusa em vez de entregar na nova. `GET /api/access`
  anuncia o recurso em `messageSessionGuard`. Contribuição de @andersonrfsilva (#347)

### Corrigido

- **Subagentes de uma sessão que entra num worktree aparecem no escritório.** O Claude Code pode deixar o transcript no
  projeto de origem e gravar os subagentes no projeto do `cwd` novo, onde o Habblaud não procurava. Agora ele olha as
  duas pastas (#209). Contribuição de @luciertanner (#335)

## [1.2.0] - 2026-12-30

### Adicionado

- **Parar o Habblaud em segundo plano:** `npm run stop` pede o encerramento da instância que mantém a porta ocupada; `--force` encerra se ela não responder. Contribuição de @edu-lara (#339)

## [1.1.2] - 2026-12-29

### Alterado

- **Botão de notificações no aparelho:** o controle de ligar e desligar as notificações agora utiliza um botão interruptor, padronizando o controle e melhorando a experiência do usuário. Contribuição de @edu-lara (#341)

## [1.1.1] - 2026-12-28

### Corrigido

- **Botão de notificações no aparelho:** fica abaixo da descrição e usa a cor de ativo quando ligado. Contribuição de @edu-lara (#336)

## [1.1.0] - 2026-12-24

### Adicionado

- **Opções dos instaladores também em inglês:** o `mod:install` aceita `--account`, `--no-permissions` e `--no-messages`
  (iguais a `--conta`, `--sem-permissoes` e `--sem-mensagens`), e o `codex:install`, `--account` e `--timeout` (iguais a
  `--conta` e `--espera`). As opções em português continuam valendo. Contribuição sugerida por @MaxRev-Dev (#323).

### Corrigido

- **Encerrar uma sessão em segundo plano encerra de vez.** Uma sessão aberta pelo **Novo agente** (`claude --bg`) voltava
  sozinha segundos depois, com outro PID, porque o Claude Code entendia que ela tinha caído; em **Assumir daqui**, a
  conversa ficava aberta duas vezes. Agora o Habblaud usa o `claude stop` nessas sessões. Contribuição de @LuizKirsch.

## [1.0.13] - 2026-12-22

### Adicionado

- **Modo claro:** escolha Escuro ou Claro em **Configurações › Aparência**. A preferência vale para os painéis e o terminal e fica guardada neste navegador; o cenário pixel art não muda. Contribuição de @edu-lara (#319).

## [1.0.12] - 2026-12-21

### Adicionado

- **Inicialização com um único comando:** `npm run start:build` compila o cliente e o servidor e depois inicia o Habblaud. Contribuição de @edu-lara (#320).
- **Atalho opcional para encerrar pelo terminal:** defina `HABBLAUD_QUIT_KEY=1` ao iniciar o servidor para poder sair com **Q** no terminal. Contribuição de @edu-lara (#320).
- **Destaque das informações de inicialização:** em terminais, as linhas com a versão e o endereço do Habblaud aparecem em amarelo e negrito; o endereço também fica clicável em terminais compatíveis com OSC 8. Contribuição de @edu-lara (#320).

## [1.0.11] - 2026-12-16

### Adicionado

- **Contexto usado por agente.** Os detalhes de um agente do Claude Code ganham a linha **Contexto** (ex.:
  "154 k de 200 k (77%)") e o cartão dele na lista lateral, uma barrinha fina que fica âmbar acima de 60% e vermelha
  acima de 85%: dá para ver de relance quem está perto de compactar. O número é a entrada da última resposta (o que a
  conversa ocupa agora), diferente dos tokens de entrada, que somam a sessão inteira, e cai junto depois de uma
  compactação. A janela vem do próprio Claude Code, pelo tap de statusline (`npm run usage:install`), que passa a gravar
  também `~/.habblaud/usage/context/<sessão>.json` com só o tamanho da janela; sem ela (com o mod, por exemplo) aparecem
  só os tokens, sem porcentagem nem barrinha, em vez de um palpite pelo modelo. Codex, Grok e agentes externos ficam
  sem. Para esconder: **Configurações › Escritório › Contexto usado**. Contribuição de @roblesleo (#308).

### Alterado

- **Agentes do Codex:** o nome do perfil informado pelo Codex aparece em destaque na lista, na gaveta e nas etiquetas do escritório. A dica mostra também o nome do personagem. Contribuição de @saulotarsobc (#307)
- **Agente principal do Codex:** quando o Codex omite o perfil, o Habblaud reconhece o nome indicado nas instruções do turno por `Habblaud-Agent` ou por um link para um único perfil TOML. Contribuição de @saulotarsobc (#307)

## [1.0.10] - 2026-12-15

### Adicionado

- **Codex lançado por um agente aparece na sala de quem o lançou.** Um `codex exec` rodado por uma sessão do Claude
  Code (um revisor numa cópia isolada do projeto, por exemplo) entra na sala dessa sessão, e não numa sala com o nome
  da pasta temporária. O hook do Codex manda junto a sessão que o lançou (`CLAUDE_CODE_SESSION_ID`); se ela não estiver
  no escritório, vale a sala da pasta, como antes. Depois de atualizar, rode `npm run codex:install` de novo.
  Contribuição de @gabrielphdc (#303).

### Corrigido

- **Novo agente não repete a mesma pasta.** Com o Habblaud no WSL, um projeto do Windows aparecia duas ou três vezes
  (`C:\projeto`, `c:\projeto` e `/mnt/c/projeto`); agora entra uma vez, com o caminho da sessão mais recente.
  Contribuição de @gabrielphdc (#302).
- **Codex e Claude Code do Windows na mesma pasta ficam na mesma sala.** Com o Habblaud no WSL ou no Docker, a sessão
  do Codex abria uma sala à parte (`C:/projeto`) ao lado da sala das sessões do Claude Code (`c/projeto`).
  Contribuição de @gabrielphdc (#302).
- **O cartão do Codex mostra o uso de agora.** Os números vinham só dos arquivos de sessão, que guardam o uso de quando
  a sessão gravou (e um `codex exec --ephemeral` nem grava): o cartão podia mostrar 8% com a janela de 5 h já esgotada.
  Agora, no começo e no fim de cada sessão e no fim de cada turno, o hook do Codex pergunta ao próprio Codex
  (`codex app-server`, `account/rateLimits/read`, sem rodar modelo nenhum), em segundo plano, e manda para a rota nova
  `POST /api/codex/usage`. A leitura acontece no máximo a cada 5 minutos por conta (`CODEX_HOME`) e só na sessão
  principal, para não multiplicar processos com várias sessões abertas. Depois de atualizar, rode
  `npm run codex:install` de novo. Contribuição de @gabrielphdc (#304).

## [1.0.9] - 2026-12-14

### Adicionado

- **Layout individual:** em **Configurações › Layout do escritório**, a opção **Individual** divide a sala de projetos
  em três cubículos iguais na horizontal, com divisórias e entradas pelo corredor. Contribuição de @edu-lara (#295).

### Alterado

- **Nomes dos layouts:** o seletor **Layout do escritório** oferece **Completo**, **Compacto** e **Individual**, com nomes
  padronizados em inglês, espanhol e francês. O aviso destaca as opções em negrito, explica que o layout Individual
  mantém as quatro áreas comuns no núcleo do prédio, como no layout completo, e divide a sala de projetos em três
  cubículos. Também informa que mudar o layout recarrega a página. Contribuição de @edu-lara (#295).

## [1.0.8] - 2026-12-11

### Adicionado

- **Rua com trânsito e chegada de carro.** Passam 8 tipos de veículo (hatch, sedã, táxi, cupê, SUV, picape, van e ônibus),
  com luz de freio e seta, e o movimento acompanha a hora do dia: mais carros no rush, poucos de madrugada. Cerca de um
  em cada quatro agentes principais chega de carro: o carro pisca, encosta no meio-fio, o agente desce, o carro segue
  viagem e ele anda pela calçada e pelo caminho de pedra até uma nova porta de vidro automática na fachada oeste, que
  abre para ele entrar. Subagentes e quem já estava no escritório ao abrir continuam como antes, e a linha do tempo
  reproduz as mesmas chegadas. Dá para desligar a chegada de carro em Ajustes → Escritório. Contribuição de
  @Rodrigolmti (#280).
- **Sons da rua:** passagem de carro e porta do carro batendo, em nova categoria "Rua" (desligada por padrão).
  Contribuição de @Rodrigolmti (#280).

### Alterado

- **A caixa de escritório vazio agora pode ser fechada** pelo botão X; ela volta quando o escritório deixa de estar
  vazio e fica vazio novamente. Contribuição de @edu-lara (#279).

## [1.0.7] - 2026-12-07

### Corrigido

- **Subagentes do Codex mostram o papel personalizado** assim que o Habblaud lê o registro da sessão, mesmo quando o
  hook chega antes. Contribuição de @zy19940510 (#286).

## [1.0.6] - 2026-12-05

### Adicionado

- **Grok Build no escritório.** A CLI `grok` entra como o Claude Code e o Codex: cada sessão aberta vira um personagem
  na sala do projeto, com o que está fazendo agora (pelo fim de `updates.jsonl`) e, quando o arquivo traz, os tokens e
  o custo da sessão. A pasta é achada sozinha (`~/.grok`, `GROK_HOME` ou `~/.grok*`); `HABBLAUD_GROK=0` desliga e
  `HABBLAUD_GROK_DIRS` aponta outras pastas. Nada é escrito na pasta do grok, e `config.toml` e arquivos de auth não são
  abertos. A janela de agentes do editor, a CLI `cursor-agent` e os cloud agents ficam de fora: o chat do editor está no
  mesmo banco das credenciais, o banco do `cursor-agent` é opaco, e os cloud agents rodam em outra máquina. No Docker a
  pasta `~/.grok` não é montada. Os agentes do Grok Build não sobem ao Habblaud World (o protocolo só conhece Claude Code
  e Codex).
- **Política de segurança:** vulnerabilidades se relatam em privado pelo GitHub; veja o `SECURITY.md`. Contribuição de
  @edu-lara (#281), cuja proposta chegou primeiro.

## [1.0.5] - 2026-12-04

### Adicionado

- **Habblaud como serviço de usuário no Linux e no WSL (`npm run service:install`).** O escritório sobe com a sessão, sem
  terminal aberto. O instalador grava `~/.config/systemd/user/habblaud.service` com o `node`, a pasta e o `PATH` da
  máquina de quem instala (sem caminhos fixos), liga o serviço e não roda o build: antes, `npm run build`. Também há
  `service:uninstall` e `service:status`. Não mexe em unidade feita à mão sem `--force`. Para subir no boot sem login,
  rode `loginctl enable-linger $USER`; o instalador só avisa.

### Corrigido

- **A conversa reaberta volta com o mesmo visual.** A aparência sorteada vinha do processo, então `claude --resume`
  (ou fechar e abrir a sessão) trazia o nome de volta, mas com outra cara. Agora a aparência fica guardada com o nome
  da sessão em `names.json`, inclusive a escolhida no editor, que não se perde quando outro agente da sala salva o dele.
- **A sessão não perde mais o próprio nome por causa de um personagem que ela mesma salvou noutra sala** (ex.: num
  worktree apagado depois). No reinício, o nome dela contava como ocupado e ela voltava com outro nome e sem o visual;
  agora o personagem de uma sala nunca bloqueia a dona dele, e um nome trocado por conflito mantém a aparência.

### Adicionado

- **Salas com o título da sessão (opcional).** Com `HABBLAUD_ROOM_TITLES=1`, cada sala usa o título da sessão do
  agente principal (o mesmo da lista lateral) em vez do nome da pasta, o que ajuda nas sessões sem projeto, cujas
  pastas têm nomes como `scratch-2026-10-18-ddf245`. O nome dado em Renomear continua valendo, e sem título a sala
  mantém o nome da pasta. Desligado por padrão.

### Corrigido

- **Contagem regressiva no idioma escolhido.** Em inglês, espanhol e francês, a contagem até o reinício do uso (e as
  outras contagens regressivas) saía com o "em" em português ("resets at 18:50 (em 3 h 52 min)"); em francês, as
  durações de dias usavam "d" no lugar de "j".

### Adicionado

- **Salas comuns compactas:** em **Configurações › Escritório › Salas comuns**, a opção **Compactas** troca os
  banheiros, a copa e o lounge por um lounge só, com copa (cafeteiras, bebedouro, máquina de lanches, mesinhas, sofá e
  TV), ao lado da recepção. O núcleo passa a ocupar uma coluna em vez de duas, e as salas de projeto começam mais
  perto da entrada. Sem banheiros, ping-pong e fliperama, os agentes ociosos fazem as outras atividades. A página
  recarrega ao trocar; o padrão continua sendo **Completas**.

### Adicionado

- **Estado da sala na placa e na luz:** a faixa à esquerda da placa de cada sala de projeto passa a mostrar o estado
  (no lugar da cor do tema): verde quando alguém trabalha, laranja piscando quando alguém precisa de você e cinza
  quando todos estão ociosos. Em repouso, a sala fica à meia-luz (os monitores continuam acesos); a luz apagada
  continua sendo "todo mundo foi embora".

### Corrigido

- **Servidor de dev em segundo plano não deixa mais o agente "esperando o shell".** Bash em segundo plano que não
  termina sozinho (`pnpm dev`, `vite`, `next dev`, `nodemon`, `--watch`, `docker compose up` sem `-d`...) não conta
  como espera desde o início; qualquer outro, depois de 10 minutos. O agente fica ocioso e o shell continua listado
  nos detalhes.

### Adicionado

- **Cidade dos projetos.** Um botão novo na barra do topo mostra uma rua em pixel art com um prédio por projeto
  aberto no escritório, numa rua por disco (C:, D:). Os worktrees entram no prédio do projeto, os andares crescem
  com os commits do git e cada janela acesa é uma sessão. Clicar num prédio deixa no escritório só as salas daquele
  projeto; o selo “Prédio” na barra volta a mostrar todos.

### Corrigido

- **Configurações: os botões das categorias de som (Avisos, Teclado, Elevador, Rodas) voltam a ter o texto
  centralizado.** O texto ficava encostado à esquerda.

### Corrigido

- **Ajuda: a seção “Controles” ocupa a largura toda.** Ficava só na coluna da esquerda, com a da direita vazia.

### Adicionado

- **O cartão “Pede permissão” explica em linguagem simples o que o agente quer fazer, com um selo de risco.** Quem
  aprova pelo escritório nem sempre é programador: em vez de só `Write`, o caminho e o diff, o cartão agora diz “O
  agente quer gravar o arquivo estado.json no caderno interno do Claude Code (~/.claude).”, “O agente quer copiar o
  arquivo consultas.sql para a pasta docs do projeto salesshark.” ou “O agente quer apagar a pasta dist e tudo que
  há dentro, na pasta do projeto loja.”, com **Risco baixo** (verde), **médio** (amarelo) ou **alto** (vermelho) e o
  porquê. Caminhos viram lugares (“na pasta do projeto X”, “na sua Área de Trabalho”, “nas suas chaves e senhas”);
  num comando com várias partes vale o pior risco; a `description` do agente aparece junto (“O agente descreve: …”,
  com o verbo traduzido quando vem em inglês). Tudo por regras, sem modelo de IA (`shared/explain.ts`), também nos
  pedidos do Codex e no modo demonstração. O nome técnico, o caminho e o comando/diff ficam recolhidos em
  **Detalhes técnicos** (um clique abre); nas perguntas do `AskUserQuestion` nada muda, e um servidor antigo (sem a
  explicação) mostra o cartão como antes.
- **`HABBLAUD_EXPLICAR=claude` (opcional, desligado por padrão):** o servidor pede ao Claude Code deste computador
  (`claude -p --model haiku`, sem hooks, plugins nem sessão gravada; tempo limite de 8 s; cache por pedido) uma frase
  melhor para cada pedido, por cima da explicação automática. Usa o plano de quem roda o Habblaud; o risco nunca
  muda.

### Alterado

- **Terminal mais compacto:** a entrada das ferramentas (comando, diff, código) e a saída sem erro ficam recolhidas;
  aparecem o título e o "… +N linhas", que abre num clique (a busca abre sozinha o trecho achado). Saída de até 2
  linhas curtas continua à vista, e a saída com erro mostra as 6 primeiras linhas. A conversa fica cerca de 60% mais
  curta.

### Alterado

- **Terminal pronto para escrever:** ao abrir o terminal de um agente, ao maximizar e ao restaurar (botão ou duplo
  clique na barra), o foco vai para a caixa de mensagem. Com a sessão encerrada ou sem caixa de mensagem, o foco
  continua na conversa, como antes.

### Corrigido

- **Entregas: o avatar e o nome do agente continuam depois que ele sai do escritório.** A entrega só achava o agente
  enquanto ele estava aberto; encerrado, o cartão caía para a inicial e o título da sessão. Agora o servidor guarda o
  último nome e aparência de cada sessão e manda na entrega (só em memória: some ao reiniciar o servidor).

### Alterado

- **Histórico: sessões de teste ficam de fora.** Sessão já encerrada que rodou numa pasta temporária (`/tmp`, ou a do
  sistema) ou que não tem nenhuma instrução sua (nem título, nem primeiro pedido) não aparece mais na lista. Vale para
  todas as ferramentas; sessão aberta no escritório aparece sempre.

### Alterado

- **Escritório:** móveis do prédio e árvores, cercas e flores do lado de fora são pintados uma vez e reaproveitados
  a cada quadro, em vez de desenhados um a um: 72,8% → 58,5% de CPU a 30 quadros por segundo (medido com GPU).

### Corrigido

- **Cache de sprites sem engasgo ao encher:** quando um cache de sprites (personagens, móveis, pisos, avatares) enche,
  ele agora descarta só a quarta parte mais antiga, em vez de zerar tudo e regenerar a tela toda de uma vez.

### Adicionado

- **O nome do personagem de um subagente vem do tipo da chamada.** Um subagente disparado como
  `code-reviewer` aparece no escritório como "Code Reviewer", em vez de um nome sorteado sem relação com
  o que ele faz. Dois do mesmo tipo ao mesmo tempo ficam "Revisor" e "Revisor 2", pela mesma regra de
  sufixo que o sorteio já usava, e o nome derivado não rouba um nome em uso. Sem tipo na chamada (e no
  `workflow-subagent`, que é interno), continua o sorteio de sempre.

### Corrigido

- **Com o Habblaud fechado, uma pergunta do agente deixava de poder ser respondida pela página, para sempre.** O
  pedido do hook era recusado quando nenhuma página estava aberta, e o hook saía na hora: abrir a página depois já
  não servia de nada, porque não havia pedido nenhum. Agora, quando o acesso remoto tem `permissions` liberado (a
  resposta pode chegar depois, pelo celular), o pedido é registado e espera. O que o larga continua a ser o prazo que
  o hook pediu (`HABBLAUD_PERMISSION_TIMEOUT`, 5 min por omissão) ou o hook ter morrido.
- **Uma pergunta com mais partes do que o escritório mostra dizia a coisa errada.** Sugeria instalar um plugin que já
  estava instalado; agora diz «esta pergunta só se responde no terminal», com as contas das duas.

### Corrigido

- **Entregas: o cache dos arquivos deixou de expulsar tudo depois de algumas leituras.** Duas leituras do mesmo
  arquivo ao mesmo tempo (duas abas, ou a mesma imagem em dois lugares) somavam os bytes dele duas vezes no total do
  cache, sem devolver os da entrada substituída. O total passava do teto de 80 MB sem o cache ter 80 MB e, a partir
  daí, cada leitura nova descartava os arquivos antigos: a mesma entrega era lida do disco (ou pedida ao auxiliar do
  computador) outra vez a cada clique. Agora quem remove uma entrada devolve os bytes dela, e o total é sempre a soma
  real do que está guardado.

### Alterado

- **Página abre mais leve:** o player do timelapse e a janela do Habblaud World passam a ser baixados só quando usados
  (o timelapse na primeira abertura; a janela do World quando o servidor do mundo está configurado ou ao abri-la).
  O pedaço principal do client (`app-*.js`) caiu de 718.878 bytes (236.489 com gzip) para 524.796 (173.383 com gzip); somando todo o JS carregado
  na abertura da página, de 827.223 (277.827 com gzip) para 769.582 (261.916 com gzip).

- **Dispensar um personagem.** Sessão que você abriu só para ler e não vai mais mexer deixava o personagem no
  escritório até desligar o computador. "Dispensar", nos detalhes do agente, manda ele embora pelo elevador: sai da
  barra lateral, das contagens da sala e dos avisos, e a sala em que todos foram dispensados apaga a luz e some. A
  sessão continua aberta no Claude Code — o servidor segue contando com ela, e o que sobe para o Habblaud World não
  muda. Ele volta sozinho assim que a sessão registrar qualquer coisa nova, e "Trazer de volta", no fim da lista
  lateral, traz todos de uma vez. A escolha é desta página (fica no navegador, não no servidor).

- **Login remoto: uma tentativa errada de qualquer pessoa não tranca mais o dono:** o freio de senha era um só para
  todos, então quem mandasse uma senha errada por janela mantinha o dono sem poder entrar (com o acesso remoto
  exposto, qualquer um consegue isso). Agora o freio é por origem (o endereço do cliente; IPv6 por /64), com um teto global de
  60 erros por 5 min para chute distribuído e no máximo 4 conferências de senha ao mesmo tempo. Atrás de um proxy
  reverso, `HABBLAUD_REMOTE_TRUST_PROXY=<ip do proxy>` faz o Habblaud ler o endereço real no `X-Forwarded-For` (só vindo
  desse proxy) e marca o cookie de sessão como `Secure` quando o proxy fala HTTPS (`X-Forwarded-Proto: https`). Sem a
  variável, nada muda além do freio por origem.

- **Economia de energia** (Configurações › Escritório, desligada por padrão): desenha o escritório sempre a 10
  quadros por segundo (5 com a janela sem foco), mesmo com gente andando, e o cenário em resolução menor e ampliado;
  nomes e balões continuam na resolução da tela, nítidos, e com o zoom bem afastado (visão geral no celular) o cenário
  ganha resolução para a pixel art não virar borrão. Mexer o mouse, a câmera ou o teclado volta ao ritmo do monitor
  na hora. Medido com GPU, 1440×900 em densidade 2: 81% → 35% de CPU (15% sem foco).

- **Escritório mais leve:** sem ninguém andando na tela, o escritório desenha a 10 quadros por segundo (5 sem foco)
  em vez de 30; volta a 30 (15 sem foco) assim que alguém anda, uma sala é montada ou cai confete. Arrastar, dar zoom
  e a câmera seguindo alguém continuam no ritmo do monitor. Medido com GPU: 79% → 35% de CPU.

- **Terminal mais leve, principalmente no celular.** O escritório continuava sendo desenhado atrás do terminal em tela
  cheia e ocupava o aparelho inteiro: a digitação chegava com atraso. Agora, com o terminal aberto numa tela de até
  600 px, o desenho do escritório para e volta quando o terminal fecha; nas telas maiores, onde o escritório segue à
  vista, ele é desenhado a 30 quadros por segundo enquanto o terminal está aberto. A rolagem do histórico ficou
  fluida: o terminal não usa mais `backdrop-filter` (com o fundo quase opaco o desfoque não aparecia e era refeito a
  cada quadro) e, no celular, fica opaco e sem sombra.

- **Sessões favoritas no Histórico:** cada sessão do Histórico ganha uma estrela. A favorita vai para a seção
  "Favoritas", no topo, e continua lá depois dos 7 dias (abre a conversa normalmente). A mesma estrela aparece na
  gaveta: ao lado do id da sessão do agente e em cada agente da lista "Agentes" da sala (subagentes e o demo ficam
  sem estrela) e na barra do terminal (sessão ao vivo ou do histórico). Ficam guardadas no navegador (até 100), sem
  sincronizar entre aparelhos.

- **Notificações no aparelho, com o Habblaud fechado (Web Push).** Em **Configurações › Notificações no aparelho**,
  "Ligar notificações neste aparelho" inscreve o aparelho no serviço de push do próprio navegador (no iPhone, a web
  app adicionada à tela de início) e "Enviar teste" manda uma notificação na hora. O corpo vai cifrado de ponta a
  ponta (RFC 8291): nem o servidor de push lê o texto. A seção só aparece onde o navegador tem `PushManager`.
  Desligado com `HABBLAUD_PUSH=0`; a identidade do servidor sai de `HABBLAUD_PUSH_VAPID_PRIVATE` ou de
  `<dados>/push-vapid.json`, gerado na primeira vez a 600. Sem dependência nova: só `node:crypto`.

- **O aviso "alguém precisa de você" chega ao celular com o Habblaud fechado.** O tipo `needs-you` dispara nos avisos
  de nível `alert` do escritório e a notificação leva só o nome do agente ("Ana 2 precisa de você"): o motivo, a sala
  e o caminho da pasta nunca saem do escritório, porque a notificação aparece na tela de bloqueio. Tocar nela abre o
  Habblaud com o agente selecionado. No máximo um aviso por agente a cada minuto e dez a cada dez minutos; acima
  disso vai um único "{N} avisos novos no Habblaud" e o resto fica na página. Cada tipo liga-se e desliga-se por
  aparelho, nas Configurações.

- **As notificações só vão para servidores de push conhecidos, e um endpoint mal formado é recusado.** O endereço
  da inscrição passa a ser validado com `new URL` e o anfitrião tem de ser de um serviço de push de navegador
  (`.push.apple.com`, `fcm.googleapis.com`, `.push.services.mozilla.com`; alargável com `HABBLAUD_PUSH_HOSTS`).
  O envio não segue redirecionamentos e desiste depois de dez segundos. Há teto de dez aparelhos inscritos e de dez
  pedidos de inscrição por minuto, e cada inscrição ou mudança de preferência deixa uma linha no log, sem o endereço
  inteiro e sem as chaves.

- **Cada tipo de aviso tem o seu teto.** Eram dez pushes por dez minutos no total, logo uma manhã de «alguém precisa
  de você» engolia o aviso que se estava mesmo à espera. Agora o teto é por tipo, e o do processo (vinte por dez
  minutos) fica só como travão. O resumo «{N} avisos novos» volta a sair na transbordagem seguinte da mesma janela, e
  vai só aos aparelhos que têm ligado algum dos tipos que transbordaram.

- **A seção de notificações diz por que não dá, em vez de desaparecer.** Quando o navegador não tem Push API, a app
  não foi aberta pelo ícone da tela de início ou a sessão expirou, a seção continua visível com o motivo e uma linha
  técnica (service worker, `display-mode`, `navigator.standalone`, código de `/api/push/status`).

- **O interruptor de cada tipo de notificação mentia depois de recarregar a página.** A página lia os valores de
  omissão em vez dos guardados para o aparelho, logo um tipo desligado aparecia ligado e o primeiro toque voltava a
  desligá-lo. Passa a haver `POST /api/push/state`, que devolve o estado deste aparelho sem levar o endereço de push
  na barra de endereços.

- **Tocar na notificação com o Habblaud já aberto abre o sítio certo.** O service worker pedia à janela para navegar
  por um método que o Safari do iPhone não garante; agora pede à própria página, por mensagem, e a navegação pelo
  service worker fica como reserva.

- **Subagente retomado com SendMessage volta a aparecer trabalhando.** Um subagente em segundo plano que já tinha
  concluído e era retomado pela sessão (SendMessage) ficava invisível até terminar, mesmo reiniciando o Habblaud: a
  conclusão da primeira execução continuava valendo. Agora ele volta à sala assim que retoma o trabalho e sai de novo
  quando conclui.

- **Membros de equipe do Claude Code aparecem no escritório e ficam lá enquanto estão ociosos.** O membro criado
  pela ferramenta Agent numa equipe era tomado por um subagente que já tinha terminado e nunca entrava. Agora ele
  entra, trabalha, fica ocioso na mesa entre uma tarefa e outra (também depois de reiniciar o Habblaud) e volta ao
  trabalho quando recebe uma nova mensagem. Ele sai do escritório quando é dispensado, quando aprova o próprio
  encerramento ou quando a sessão termina.

- **Lista de tarefas no rodapé do terminal.** Entre a linha de estado ("Editando App.tsx…") e a caixa de mensagem, a
  janela do terminal mostra as tarefas da sessão com a contagem e a barra de progresso, como a gaveta do agente já
  mostrava. Recolhida, fica só a contagem e o passo atual ("Tarefas 3/7 · Escrevendo os testes"); aberta, a lista
  inteira, com o que está em andamento em destaque. Aberta ou recolhida, a escolha fica guardada. Sem tarefas, a lista
  não aparece, e no histórico de sessões também não (o transcript antigo não traz tarefas).

- **As tarefas das sessões abertas no app do Claude Code agora aparecem.** A lista de tarefas (na gaveta do agente, na
  da sala e no rodapé do terminal) entendia só o `TodoWrite` do terminal e o `update_plan` do Codex; no app (aba Code)
  quem mantém a lista é a ferramenta `mcp__ccd_turn__update_plan`, então essas sessões ficavam sempre em "0 tarefas".
  O Habblaud lê agora as três formas dela — a lista inteira, "andou um passo" e "concluiu/começou o passo N" — e o
  balão do personagem diz "Atualizando a lista de tarefas" no lugar de "ccd_turn: update plan".

- **Responder pelo escritório as perguntas de fim de turno do app do Claude Code.** Quando o agente termina o turno
  com a caixa de "próximo passo" — o resumo do que fez e uma pergunta com botões —, ela aparece agora no rodapé do
  terminal e na gaveta do agente, logo acima da caixa de mensagem: clicar num botão manda a resposta à sessão como se
  você a tivesse digitado (precisa do plugin `habblaud-mensagens`). Na barra lateral, a linha do agente passa a mostrar
  a pergunta no lugar da última coisa que ele fez, então dá para ver de longe quem está esperando. A pergunta sai
  sozinha quando a sessão recebe o próximo prompt, respondido por aqui ou pelo Claude Code. Botão que é ação do
  próprio app (commit, abrir PR) aparece desligado, com a dica de que só de lá dá para fazer. Essas perguntas não
  passam pelo hook de permissão (o app aprova as ferramentas dele sozinho): o Habblaud as lê do transcript.

- **Logo da sua empresa:** um `logo.png` em `~/.habblaud/brand/` (no Docker, `/data/brand/`) substitui o ícone da barra
  superior, da tela de abertura, o favicon e a placa da recepção; um `signage.png` opcional vale só para a placa. Vale
  ao recarregar a página, sem recompilar nem reiniciar.

- **Celular com login e HTTPS (opcional, desligado até configurar):** `npm run remote:setup` pergunta usuário, senha
  (guardada só como hash scrypt no `.env`), um nome para o endereço (`https://<nome>.local`) e, se quiser, um endereço
  próprio (ex.: `meuclaude.home`). Ele cria uma CA local e o certificado do servidor e deixa o anúncio do
  `<nome>.local` rodando como serviço. O celular entra numa **segunda porta** (443 se estiver livre, senão 4748), que
  só é publicada depois do setup: toda requisição nela exige login, e por padrão o celular **aprova e recusa pedidos
  de permissão**; mensagens, terminal (com as **Entregas**: o que cada agente terminou, com resumo e anexos) e o
  Novo agente só com `HABBLAUD_REMOTE_ALLOW`. A porta 4747 continua só no computador e sem login. **Configurações ›
  Acesso pelo celular › Sair** encerra o login daquele aparelho (uma cópia do cookie também deixa de valer). Contribuição de
  @jasminaladdn (#96).

- **Novo agente (botão + na barra do topo, opt-in com `HABBLAUD_PTY=1`):** começa uma sessão do Claude Code em
  segundo plano no computador (`claude --bg`), na pasta escolhida (os projetos recentes vêm sugeridos), com o pedido
  escrito e anexos; ela aparece no escritório e recebe mensagens e permissões pelo Habblaud. Numa pasta que o Claude
  Code ainda não conhece, abre a tela de sessão nova do app do Claude preenchida. No Docker, quem começa é o auxiliar
  do host (`npm run codex:bridge`, que agora roda também sem o Codex). Pelo celular, também precisa de `spawn` em
  `HABBLAUD_REMOTE_ALLOW`.

- **Ditado** no Novo agente e na caixa de mensagem: o navegador grava e o **Whisper local** transcreve (`whisper-cli`
  + `ffmpeg` + um modelo multilíngue); a voz não sai do computador. Sem eles, o botão não aparece.

- **Espera de até 24 h pelo escritório:** `HABBLAUD_PERMISSION_TIMEOUT` aceita até 86400 s (antes 1800, e o plugin
  cortava em 330 s). O padrão continua 5 min. Numa espera longa, sem nenhuma página que responda por 5 min (e sem o
  celular com login configurado para responder), o pedido volta ao terminal.

- **Mensagens para sessões do app desktop do Claude:** o plugin `habblaud-mensagens` também pergunta ao Habblaud nas
  sessões com `CLAUDE_CODE_ENTRYPOINT=claude-desktop` (antes só nas que tinham terminal na tela).
- Pedido esperando sem botões no escritório (o hook já devolveu ao terminal, ou a sessão abriu sem o plugin): o
  rodapé do terminal diz para responder no Claude Code (ou no Codex).

### Segurança

- Na porta remota, quem separa "do próprio computador" de "da rede" é a porta em que a conexão chegou, nunca o
  cabeçalho Host. As rotas dos hooks, dos plugins e do auxiliar do host, o terminal interativo, o editor de
  personagem e renomear salas nunca valem por ela, nem com login.
- A CA local só assina `localhost`, nomes `.local`, o endereço próprio e IPs de rede privada (`nameConstraints`
  crítico): mesmo com a chave vazada, um certificado para outro site é recusado. A chave nunca vai para o container.
- Sessão em cookie `HttpOnly`, `SameSite=Strict` e `Secure`, assinado com HMAC (trocar a senha derruba todas). Uma
  conferência de senha por vez, contada antes do scrypt; depois de 5 senhas erradas seguidas, cada tentativa espera
  de 1 s a 5 min.
- No Docker, o auxiliar do host só lê arquivos de entrega de pastas de projeto conhecidas (as que o Claude Code tem em
  `<conta>/projects`), da pasta temporária e dos anexos, e nada com cara de segredo. Arquivos e ditado usam rodadas
  com espera (o servidor só responde quando chega trabalho), em vez de perguntar a cada meio segundo.

### Corrigido

- Celular: tocar num campo de texto não dá mais zoom (o Safari do iPhone amplia campos com letra menor que 16 px).

- No timelapse, os avisos do canto ficam acima da barra de reprodução, em vez de cobrir a linha do tempo e os botões.
- Com muitas contas ou a janela estreita, os cartões de uso vão para uma segunda linha da barra superior, em vez de
  cobrir os botões da direita (zoom, Meu dia, Configurações, Ajuda).
- No celular (até 480 px), a barra superior não corta mais o logo e o botão do painel lateral: os
  contadores descem para a linha dos cartões de uso.
- "Meu dia" no celular: o seletor Demonstração | Dados reais não sai mais da tela (em francês, nem a 390 px).
- Dois pedidos de permissão do mesmo agente no mesmo instante: o detalhe do mais novo não diz mais que há outro
  pedido esperando atrás dele.
- "Meu dia": o limite de 1.000 esperas por dia vale também quando todas estão abertas (antes a lista e o arquivo do
  dia cresciam sem teto).
- Um arquivo de conversa reescrito no mesmo lugar (em vez de só crescer) volta a ser lido do começo; antes o
  conteúdo novo era ignorado ou lido a partir do meio.

### Adicionado

- Terminal interativo pelo teclado: **F6** alterna o foco entre o terminal e a barra da janela (lá dentro, Tab e Esc
  são do Claude Code). Com o foco fora do terminal, **Esc** fecha a janela, e o foco volta para quem a abriu.

### Corrigido

- "Assumir daqui" numa sessão que ainda não tinha recebido nenhuma mensagem encerrava a sessão no outro terminal e o
  terminal novo saía na hora (`claude --resume` não acha conversa sem mensagens). Sem conversa gravada, o Habblaud abre
  uma sessão nova na mesma pasta (não há nada a retomar).
- Janela do terminal interativo depois de reiniciar o servidor: ela ficava aberta como se a sessão continuasse. Agora
  mostra "reconectando…" enquanto a ligação tenta voltar e "encerrado" quando o servidor não tem mais aquele terminal.
  Tecla que não chega ao servidor vira um aviso na tela, em vez de sumir sem aviso.
- Colar um texto de mais de 64 K caracteres no terminal interativo: o servidor recusava e o texto sumia. Agora vai em
  pedaços, na ordem.
- Cada terminal interativo tem a sua fila de teclas: trocar de aba no meio de um envio não manda teclas ao terminal
  errado, e um terminal que não responde não segura o outro.
- O terminal de leitura (T num subagente, Histórico) abria atrás da janela do terminal interativo. As duas agora se
  revezam no mesmo lugar, como já acontecia ao abrir o interativo.
- Título da janela do terminal interativo sem título da conversa: mostrava o caminho inteiro da pasta e espremia o
  nome do agente. Agora mostra o nome da sala.

- **O Claude Code do Windows aparece no escritório quando o Habblaud roda no WSL.** Antes só entravam os agentes
  abertos dentro do WSL: as sessões do Claude Code instalado no Windows (inclusive o do app de desktop) ficavam de
  fora. Agora o Habblaud também observa as pastas `.claude*` do perfil do Windows (`/mnt/c/Users/<você>/`), como
  uma conta a mais, e as salas usam o caminho montado (`/mnt/c/...`). É só para acompanhar: mandar mensagens,
  responder permissões e o terminal continuam valendo para os agentes do WSL, e os instaladores (`mod:install`,
  `hooks:install`, `usage:install`) não mexem no Claude Code do Windows. `HABBLAUD_CLAUDE_DIRS` continua
  substituindo a detecção.

### Mudado

- O `docker:up` instala o mod do Habblaud nas contas do Claude Code que ainda não o têm (uso de 5h/semanal ao vivo,
  responder e mandar mensagens pelo escritório), pelo mesmo caminho do `npm run mod:install`. Antes ele só atualizava
  quem já tinha. Para pular: `npm run docker:up -- --no-mod`.

- **Comandos de barra pela caixa de mensagem (Claude Code):** uma mensagem que começa com `/` (`/compact`,
  `/model opus`) roda o comando na sessão, como se você o tivesse digitado no terminal dela; antes voltava como "não
  entregue". Com o agente ocupado, o comando espera o turno terminar, e um comando que a sessão não conhece volta
  como não entregue, com o motivo. Sessões abertas pegam a mudança com `/reload-plugins`.
- Comandos que abrem um painel no terminal da sessão (`/usage`, `/config`, `/help`, `/model` sem argumento…) não são
  mandados pela caixa: ela avisa por quê e o texto fica nela, em vez de deixar um painel aberto num terminal que
  ninguém está olhando. A lista desses comandos foi revisada com os comandos nativos do Claude Code 2.1.296, e só os
  nativos são barrados: um comando de plugin, seu ou de um servidor MCP com o mesmo nome passa.

- **Menu de comandos na caixa de mensagem (Claude Code):** digite `/` no começo e a caixa lista os comandos que a
  sessão do agente tem (os do Claude Code, os de plugins, os seus e os de servidores MCP), com a descrição. Filtra
  enquanto você digita; as setas andam, `Enter` ou `Tab` completam e `Esc` fecha. Os que abrem um painel vêm marcados
  com "só no terminal". A lista vem da própria sessão, pelo plugin `habblaud-mensagens`: sessões abertas a mandam
  depois de um `/reload-plugins`.

- **Citar arquivos com `@` na caixa de mensagem:** digite `@` e o começo do nome e a caixa lista os arquivos do
  projeto do agente que casam, com busca aproximada; `Enter` ou `Tab` põem `@caminho` na mensagem. A lista segue o
  `.gitignore` (fora de um repositório git, uma caminhada curta pela pasta) e nunca mostra arquivos de ambiente,
  chaves ou pastas de credenciais. No Docker, quem lista é o auxiliar do host (`npm run codex:bridge`), que precisa
  ser reiniciado depois desta atualização.

- **Anexos na caixa de mensagem:** cole (`Ctrl`/`⌘`+`V`) ou arraste imagens e arquivos para a caixa; eles aparecem em
  cima dela, com miniatura, e vão com a mensagem (até 5, 15 MB cada; dá para mandar só os anexos). São gravados em
  `~/.habblaud/attachments/`, como os do Novo agente, e a mensagem leva os caminhos para o agente ler. As pastas de
  anexos com mais de uma semana passam a ser apagadas quando chegam anexos novos de uma mensagem.

- **Terminal do agente:** a saída de um comando de barra (`/compact`, `/context`, o de um plugin…) aparece como uma
  resposta comum, e não mais numa linha "Saída de /x" com o texto escondido em "detalhes". Assim ela também aparece no
  filtro "Só prompts". Uma linha comprida demais (o comando de um hook, por exemplo) vem encurtada.

### Novo

- **OpenCode no escritório (opcional).** Com `HABBLAUD_OPENCODE_URL` apontando para o `opencode serve`, as sessões dele entram no escritório como agentes principais, na sala da pasta do projeto, e os subagentes como subagentes do principal, com as atividades das ferramentas. Se o servidor cai, os agentes saem e voltam quando ele volta, sem poluir o log. Só leitura por enquanto e desligado por padrão.

- **Agentes externos: outras ferramentas no escritório (ex.: Grok).** Uma ferramenta sem suporte próprio entra no
  escritório mandando eventos para `POST /api/external/events` (de um script, hook ou wrapper; o
  `scripts/agent-event.mjs` faz isso pela linha de comando): `start`, `prompt`, `activity`, `waiting`, `idle` e `end`.
  Cada ferramenta vira uma conta e cada sessão, um personagem na sala do projeto, com o nome da ferramenta no selo
  (como o **CODEX**). Só vale pelo próprio computador, nunca sobe ao Habblaud World e `HABBLAUD_EXTERNAL=0` desliga.

- **Windows nativo (sem Docker nem WSL):** o Habblaud roda no Windows 10/11 com Node, inclusive o terminal
  interativo, Assumir daqui, os instaladores e o Novo agente. O acesso pelo celular funciona pelo IP (sem o
  anúncio `.local` automático). `npm run demo` passa a usar `--demo` (vale também fora do Windows); o CI roda
  no Ubuntu e no Windows.

### Corrigido

- No Windows, os arquivos entregues pelos agentes (`C:\...`, em links ou soltos no texto) eram rejeitados como
  "caminho inválido", e as pastas temporárias e scratch do Claude apareciam na lista do Novo agente. A lista do `@`
  também aceita a pasta `C:\...` do projeto.

- No Windows, `~` e `/projects/` com `\` no `CLAUDE_CONFIG_DIR` e no `transcript_path` do statusline.
- `claude.cmd` (npm) e o `claude.exe` do bun agora rodam nos instaladores, no Novo agente e no terminal: o Habblaud
  roda direto o programa que eles chamam, então o pedido vai inteiro (com quebras de linha). Um `.cmd`/`.bat`
  desconhecido roda pelo `cmd.exe`, escapado (aí um pedido de várias linhas chega numa linha só).
- Terminal aberto por um intermediário (um `.bat`, um wrapper): o escritório não o reconhecia como o terminal do
  agente, porque o Claude Code é um processo filho. Agora o terminal passa a ser do Claude Code que aparece no
  registro de sessões descendendo do processo aberto.
- Agente que ficava "trabalhando" depois de terminar: duas gravações do registro de sessões no mesmo tique do relógio
  e do mesmo tamanho ("busy" -> "idle") não eram relidas. Acontecia mais no Windows (mtime avança a cada ~16 ms).
- Testes que passavam do prazo ou dependiam de `/` e de permissões POSIX agora passam no Windows.

Para atualizar: `git pull` e reinicie o Habblaud (no Docker, `npm run docker:up`, que agora também cria e monta a chave
do hook do Codex): o hook novo do Codex só aceita a decisão de um Habblaud atualizado. No Windows, rode
`npm run codex:install` de novo e aprove os hooks do Habblaud outra vez em `/hooks` no Codex, porque o comando deles
mudou.

- **Aprovar o Codex do terminal pelo escritório, ao mesmo tempo que o terminal.** O `codex` no terminal, que roda as
  sessões no daemon do app-server, mostra o pedido de aprovação no cartão **Pede permissão** e no terminal juntos, sem
  prazo: vale o que você responder primeiro, e o cartão fecha sozinho quando a resposta é no terminal. Os botões são
  **Aprovar**, **Aprovar nesta sessão** (quando o Codex oferece) e **Recusar** (sem motivo); o cartão mostra o
  comando de dentro, sem o `pwsh.exe -Command` em volta. Um pedido de acesso à rede e o texto que o Codex quer digitar
  num terminal aberto ficam só no terminal, porque o cartão não mostraria o que está sendo aprovado. Funciona sem os
  hooks, com o Habblaud no modo Node e o terminal ligado; o Habblaud só se junta a um daemon que já está rodando e às
  conversas que ele já tem carregadas, nunca inicia nem configura o daemon nem carrega uma conversa, e solta cada uma
  60 s depois de o turno fechar (assina de novo quando um turno abre) e também depois de 30 min de turno aberto sem
  nenhum evento da conversa (o terminal pode ter fechado no meio do turno; com ele aberto, um cartão sem resposta por
  30 min fecha e a aprovação fica no terminal), para não segurar a sessão de um terminal que
  você fechou (o Codex a descarrega num prazo dele depois de ficar ociosa e sem ninguém inscrito, de 1 a 2 minutos no
  teste com o 0.160.1 e de até 30 no código do Codex, e a trava some). No Windows, ele usa o
  `codex.exe` do PATH (com o Codex instalado só pelo npm, aponte `HABBLAUD_CODEX_BIN` para o executável nativo).
  `HABBLAUD_CODEX_APPSERVER=0` desliga. Nos demais clientes do Codex (o app, a extensão do VS Code e a CLI fora do
  daemon), vale o hook, com os 25 s de espera.

- **Mais do que o Codex faz, no escritório e no terminal.** Uma pergunta do Codex deixa o personagem esperando você,
  com as perguntas; o plano do code mode atualiza as tarefas; os subagentes do multiagente novo contam e chegam com a
  tarefa como título; busca na web, espera e geração de imagem viram atividades; um comando que continua rodando
  depois do turno deixa o personagem "esperando um shell". O terminal mostra também o comando em andamento, o plano,
  as perguntas e os subagentes disparados, e o escritório e o histórico trazem o nome que a conversa tem no Codex.

### Corrigido

- Uma sessão do Codex aberta e parada sumia do escritório depois de 12 horas, e uma que fechou à força ficava até lá.
  Agora o Habblaud confere se o Codex ainda segura a trava da sessão (sem nunca travá-la): no Windows e no Linux, a
  sessão fica enquanto estiver aberta e sai segundos depois de o processo que segura a trava fechar, mesmo à força
  (com o `codex` do terminal no daemon, quando o daemon descarrega a conversa, num prazo do próprio Codex); no macOS,
  no Docker e com a pasta do Codex noutro kernel ou na rede (o `/mnt/c` do WSL2, NFS, pasta compartilhada de VM),
  continua o prazo de 12 h. Uma trava que parece solta não tira a sessão enquanto o arquivo dela cresce ou chegam
  eventos de hook.
- Um subagente do Codex que ainda não tinha concluído saía do escritório, entregando no meio do trabalho, quando a
  trava dele sumia: o Codex a solta e a retoma com o mesmo id quando o pai manda um `followup_task`. Agora ele espera 2
  minutos antes de sair.
- No macOS e no Docker, um turno do Codex calado por 30 minutos (um comando longo) ficava ocioso para sempre, mesmo
  quando voltava a escrever. Agora o personagem volta a trabalhar quando o arquivo volta a crescer, e o corte dos 30
  minutos vale também para o subagente, que então entrega.
- Reiniciado no meio de um turno longo do Codex, o Habblaud mostrava a sessão ociosa (e depois um tempo de turno
  errado): ele lia só o fim do arquivo. Agora lê de trás para frente até o começo do turno.
- Um subagente do Codex criado com a história do pai repetia as atividades, o título e os números do pai.
- Comandos do Codex no Windows apareciam como `pwsh.exe -Command …` ou `cmd.exe /c …`, e push e PR do GitHub rodados
  assim não contavam. Agora aparece o comando de dentro.
- O histórico do Codex perdia sessões principais para os subagentes, que tomavam as vagas, e no Windows dependia da
  data de modificação dos arquivos, que às vezes fica parada. Agora os subagentes saem antes do corte e a data é a das
  conversas.
- Numa conversa revertida do Codex (dois arquivos para a mesma conversa), o escritório e o histórico podiam abrir o
  arquivo abandonado, porque no Windows a data de modificação fica parada durante as escritas. Agora vale o arquivo
  de última linha mais recente.
- O uso do Codex num plano só semanal mostrava um "5h —" fixo, e o de uma conta sem sessão aberta não se renovava
  depois de uma sessão curta. Agora o cartão mostra só os medidores do plano, e o Habblaud relê o uso a cada minuto.
- No Windows, o `codex:install` gravava um comando que o PowerShell, onde o Codex roda os hooks, não executava, e a
  limpeza de cópias antigas podia mudar de lugar os hooks de outros apps. Rode o `codex:install` de novo e aprove os
  hooks outra vez em `/hooks`.
- No Docker, `HABBLAUD_CODEX=0` no `.env` não impedia montar as pastas do Codex, uma pasta do Codex sem `sessions/`
  era montada, e os nomes das conversas (`session_index.jsonl`) não eram.
- No Windows, a mesma pasta escrita de outro jeito (`\\?\C:\…`, `file:///…` ou com o drive minúsculo) virava outra sala
  entre o Claude Code e o Codex. As salas e os personagens atuais continuam.
- O canal paralelo não percebia um daemon do Codex morto ou travado: o cartão ficava aberto e o proxy do Habblaud
  seguia vivo, impedindo ligar a um daemon novo. Agora o Habblaud confere o daemon a cada 15 s e, sem resposta em 10 s,
  derruba a ligação: os cartões fecham, os pedidos novos vão pelo hook e ele se liga de novo logo depois. Uma ligação
  que não fica pronta cai em 15 s, e uma recusa do daemon (no handshake, no `initialize` ou no `thread/resume`) deixa
  uma linha no log.
- Depois do prazo do hook do Codex, o cartão ainda aceitava **Aprovar** e registrava "Aprovado no Habblaud" sem que o
  Codex recebesse nada. Agora os botões desligam no prazo, e uma decisão atrasada é recusada.
- Um pedido do canal paralelo que só oferecia `cancel` abria um cartão sem nenhum botão. Agora ele fica só no terminal.
- No Codex 0.160.1, a mensagem do multiagente vem cifrada, e o título, a atividade e o terminal do subagente mostravam
  o texto cifrado ou o cabeçalho do envelope ("Message Type: …"). Agora vale o nome da tarefa, e o terminal mostra
  "(mensagem cifrada)".
- O subagente disparado por outro subagente do Codex sumia da barra lateral, e os detalhes do subagente não listavam
  os filhos dele. Agora ele aparece logo depois do pai, e os detalhes do pai trazem a seção **Subagentes**.
- Um comando do code mode do Codex encerrado no fim do turno virava "Erro em Bash [Código de saída -1]" depois do
  "Concluiu", e um subagente mostrava "Concluiu" duas vezes.

### Segurança

- Com a porta do Docker aberta na rede, qualquer um que alcançasse o Habblaud conseguia forjar eventos do Codex (criar
  agentes, encerrar sessões). Agora os eventos do hook que não vêm pelo loopback só valem com a prova da chave local
  `~/.habblaud/codex-hook.key`. Rode `npm run docker:up` de novo. No Linux com o Docker Engine e um uid diferente de
  1000, a chave fica com modo 0640 e o container ganha o grupo dela, para conseguir lê-la, desde que esse grupo seja só
  seu.
- O hook do Codex aceitava a decisão de qualquer programa que ocupasse a porta do Habblaud com ele parado. Agora ele
  só decide com a prova da mesma chave. Depois de atualizar, reinicie o Habblaud.
- Um token cortado ao meio podia escapar da máscara de segredos nos textos que o Claude Code e o Codex mostram
  (prompts, comandos, buscas, perguntas, plano, tarefas, títulos, detalhes de erro, pedidos de subagente, mensagens,
  respostas, links do GitHub e o cartão de permissão do Codex): a máscara agora vem antes de qualquer corte.


### Créditos

Esta versão reúne os pull requests da comunidade integrados em dois passos (o primeiro no PR de integração contra a `main`, o segundo neste). A autoria de cada um permanece nos commits originais.

- Sessão que troca de worktree: segue o transcript movido e muda de sala — [#105](https://github.com/marmottajr/habblaud/pull/105) (@lucarecio)
- fix(i18n): traduz o rótulo "filtrado" do feed — [#108](https://github.com/marmottajr/habblaud/pull/108) (@lpalvess)
- fix(color): devolve magenta para cor malformada em vez de NaN — [#112](https://github.com/marmottajr/habblaud/pull/112) (@lpalvess)
- test(ordem-da-lista): cobre a ordem de agentes e salas da barra lateral — [#114](https://github.com/marmottajr/habblaud/pull/114) (@lpalvess)
- test(subagentes): cobre conclusão por inatividade e leitura de arquivos — [#115](https://github.com/marmottajr/habblaud/pull/115) (@lpalvess)
- feat(historico): botão para copiar o comando que retoma a sessão — [#116](https://github.com/marmottajr/habblaud/pull/116) (@lpalvess)
- feat(gaveta): mostra quantas vezes a conversa de cada sessão foi compactada — [#117](https://github.com/marmottajr/habblaud/pull/117) (@lpalvess)
- Registro: ignora sessão órfã com o PID reaproveitado — [#134](https://github.com/marmottajr/habblaud/pull/134) (@caixeta7)
- Fix untranslated Portuguese fragments in UI labels and the Claude Code mod — [#141](https://github.com/marmottajr/habblaud/pull/141) (@leon101noel)
- Terminal no celular: a janela sobe com o teclado virtual — [#184](https://github.com/marmottajr/habblaud/pull/184) (@andersonrfsilva)
- Terminal: tabelas de markdown de verdade e links que abrem numa aba nova — [#185](https://github.com/marmottajr/habblaud/pull/185) (@andersonrfsilva)
- Bump playwright-core from 1.64.0 to 1.65.1 — [#248](https://github.com/marmottajr/habblaud/pull/248) (@dependabot)
- Bump vite from 8.3.4 to 8.4.0 — [#267](https://github.com/marmottajr/habblaud/pull/267) (@dependabot)
- Bump vitest from 5.0.3 to 5.1.2 — [#268](https://github.com/marmottajr/habblaud/pull/268) (@dependabot)
- Bump @types/node from 22.20.5 to 22.20.7 — [#269](https://github.com/marmottajr/habblaud/pull/269) (@dependabot)
- fix(contas): conta única do Claude Code se chama Claude Code, como a do Codex — [#110](https://github.com/marmottajr/habblaud/pull/110) (@alexanderbraga)
- feat(servico): Habblaud como serviço de usuário do systemd (Linux e WSL) — [#153](https://github.com/marmottajr/habblaud/pull/153) (@lpalvess)
- Personagem: aparência e nome ficam com a sessão — [#155](https://github.com/marmottajr/habblaud/pull/155) (@andreykamada)
- Salas com o título da sessão (HABBLAUD_ROOM_TITLES) — [#158](https://github.com/marmottajr/habblaud/pull/158) (@HulianBuligon)
- fix(i18n): contagem regressiva e dias no idioma ativo — [#172](https://github.com/marmottajr/habblaud/pull/172) (@diegotimoteo)
- Escritório: opção de salas comuns compactas — [#174](https://github.com/marmottajr/habblaud/pull/174) (@cedric-vermeulen)
- Escritório: estado da sala na placa e shell longo não prende o agente — [#176](https://github.com/marmottajr/habblaud/pull/176) (@cedric-vermeulen)
- Cidade dos projetos: um prédio por projeto, com o escritório filtrado ao clicar — [#178](https://github.com/marmottajr/habblaud/pull/178) (@thiagovillela98-glitch)
- Configurações: os botões de Tocar voltam a ter o texto centralizado — [#179](https://github.com/marmottajr/habblaud/pull/179) (@reeny404)
- Ajuda: a seção Controles ocupa a largura toda — [#181](https://github.com/marmottajr/habblaud/pull/181) (@reeny404)
- Cartão “Pede permissão”: explicação em linguagem de leigo com selo de risco — [#183](https://github.com/marmottajr/habblaud/pull/183) (@adrianovvz)
- Terminal mais compacto: entrada das ferramentas e saída sem erro recolhidas — [#190](https://github.com/marmottajr/habblaud/pull/190) (@andersonrfsilva)
- Terminal: foco na caixa de mensagem ao abrir, maximizar e restaurar — [#196](https://github.com/marmottajr/habblaud/pull/196) (@andersonrfsilva)
- Entregas: avatar e nome do agente continuam depois que ele sai do escritório — [#201](https://github.com/marmottajr/habblaud/pull/201) (@andersonrfsilva)
- Histórico: sessões de teste (pasta temporária ou sem instrução) ficam de fora — [#202](https://github.com/marmottajr/habblaud/pull/202) (@andersonrfsilva)
- Escritório: móveis e props estáticos desenhados em camadas pré-pintadas — [#204](https://github.com/marmottajr/habblaud/pull/204) (@andersonrfsilva)
- Arte: cache de sprites descarta só os mais antigos ao encher, em vez de zerar — [#205](https://github.com/marmottajr/habblaud/pull/205) (@andersonrfsilva)
- Bundle: timelapse e janela do Habblaud World baixados só quando usados — [#206](https://github.com/marmottajr/habblaud/pull/206) (@andersonrfsilva)
- Subagente: o tipo da chamada vira o nome do personagem — [#213](https://github.com/marmottajr/habblaud/pull/213) (@freskhu)
- Responder pelo escritório: o pedido espera quem só chega depois — [#214](https://github.com/marmottajr/habblaud/pull/214) (@freskhu)
- fix(entregas): devolve ao cache os bytes da entrada substituida — [#236](https://github.com/marmottajr/habblaud/pull/236) (@AndreAlmeidaDC)
- Acesso remoto: freio do login por origem, com teto global, e proxy confiável (X-Forwarded-For e cookie Secure) — [#197](https://github.com/marmottajr/habblaud/pull/197) (@andersonrfsilva)
- Escritório a 10 qps quando nada anda na tela; economia de energia sempre a 10 — [#199](https://github.com/marmottajr/habblaud/pull/199) (@andersonrfsilva)
- Sessões favoritas: estrela no Histórico, na gaveta e no terminal — [#200](https://github.com/marmottajr/habblaud/pull/200) (@andersonrfsilva)
- Notificações no aparelho, com o Habblaud fechado (Web Push) — [#215](https://github.com/marmottajr/habblaud/pull/215) (@freskhu)
- Dispensar um personagem: a sessão continua, o agente sai do escritório — [#219](https://github.com/marmottajr/habblaud/pull/219) (@yjdutra)
- Claude Code do Windows visto pelo WSL: o PID é conferido na lista do Windows — [#233](https://github.com/marmottajr/habblaud/pull/233) (@artmoura)
- Subagentes: o retomado por SendMessage volta a aparecer trabalhando — [#216](https://github.com/marmottajr/habblaud/pull/216) (@carmoviz)
- Claude Code no modo Teammate: membros ociosos entre tarefas permanecem na sala — [#266](https://github.com/marmottajr/habblaud/pull/266) (@geversonsto)
- Tarefas: lê a lista do app do Claude Code e mostra no rodapé do terminal — [#217](https://github.com/marmottajr/habblaud/pull/217) (@yjdutra)
- Responder pelo escritório as perguntas de fim de turno do app do Claude Code — [#218](https://github.com/marmottajr/habblaud/pull/218) (@yjdutra)
- Terminal interativo: o que ficou para depois do #37 e "Assumir" de sessão sem conversa — [#125](https://github.com/marmottajr/habblaud/pull/125) (@HugoMata)
- Logo da empresa: PNGs em <pasta de dados>/brand/ substituem a marca — [#106](https://github.com/marmottajr/habblaud/pull/106) (@lucarecio)
- docker:up instala o mod do Habblaud nas contas do Claude Code que ainda não o têm — [#109](https://github.com/marmottajr/habblaud/pull/109) (@alexanderbraga)
- Avisa quando o uso de uma conta chega a 80% e 95% — [#118](https://github.com/marmottajr/habblaud/pull/118) (@lpalvess)
- Colar e arrastar anexos na caixa de mensagem — [#124](https://github.com/marmottajr/habblaud/pull/124) (@Alan-Augusto)
- Fonte do OpenCode: sessões e subagentes no escritório — [#170](https://github.com/marmottajr/habblaud/pull/170) (@HulianBuligon)
- Agentes externos: outras ferramentas no escritório (ex.: Grok), sem subir ao Habblaud World — [#240](https://github.com/marmottajr/habblaud/pull/240) (@janeiaraujo)
- Habblaud no Windows nativo (sem Docker nem WSL) — [#163](https://github.com/marmottajr/habblaud/pull/163) (@diegotimoteo)
- Codex com paridade ao Claude: aprovar pelo escritório junto com o terminal, pelo canal do app-server, com a chave HMAC do hook. No Windows o comando do hook continua `node "<hook>"` — [#49](https://github.com/marmottajr/habblaud/pull/49) (@rsilveiradesouza)

## [1.0.4] - 2026-12-04

### Corrigido

- **Codex no Windows: os hooks do Habblaud passam a rodar.** O `npm run codex:install` gravava o comando do hook com
  aspas simples, como num shell POSIX, mas no Windows o Codex roda os hooks pelo PowerShell (ou pelo `cmd.exe`), e
  nenhum dos dois entende aspas simples: os hooks falhavam em silêncio, e o Codex aparecia no escritório com atraso e
  sem avisar quando precisava de você. No Windows o comando agora é `node "<caminho do hook>"`, que roda no PowerShell
  e no cmd (precisa de um Node 22+ no PATH); rode `npm run codex:install` de novo e aprove os hooks em `/hooks`. — [#275](https://github.com/marmottajr/habblaud/pull/275) (@pedwill57-sudo)
- **Segurança: pedidos que mudam o escritório só são aceitos da própria página do Habblaud.** Uma página aberta em
  outra porta do computador (por exemplo, `http://localhost:8080`) não consegue mais mandar mensagens, permissões ou
  novo agente ao Habblaud rodando em `http://localhost:4747`: só a página servida pelo próprio Habblaud passa. Antes o
  guard de Origin conferia só o protocolo e o hostname (`http://localhost`), e qualquer porta do localhost era aceita;
  agora a porta também precisa bater. — [#187](https://github.com/marmottajr/habblaud/pull/187) (@andersonrfsilva)
- **Segurança: acesso remoto — lista de tokens encerrados ilegível invalida as sessões anteriores (falha fechada); erro no aviso de versão nova não derruba o servidor.** — [#188](https://github.com/marmottajr/habblaud/pull/188) (@andersonrfsilva)
- **Segurança: o cabeçalho Host com porta fora do intervalo (0 ou acima de 65535) passa a ser recusado.** — [#270](https://github.com/marmottajr/habblaud/pull/270) (@edu-lara)

### Interno

- **Testes: o teste do tema do uplink não depende mais da data** (o CI voltou a ficar verde). — [#264](https://github.com/marmottajr/habblaud/pull/264) (@diegotimoteo)
- **Docker: imagem base node:24-alpine atualizada.** — [#166](https://github.com/marmottajr/habblaud/pull/166) (@dependabot)

## [1.0.3] - 2026-10-16

### Corrigido

- **Cidade: “Responder” e “Mostrar no escritório” nos avisos voltam ao escritório e abrem o pedido do agente.** Com
  a cidade aberta, o clique no aviso de um pedido ou pergunta (e na notificação do navegador, no chip de pedidos da
  barra e nas Entregas) não fazia nada visível: o agente era escolhido atrás da cidade. Agora a cidade fecha, a
  gaveta abre no agente e o cartão do pedido recebe o foco.

## [1.0.2] - 2026-10-16

### Corrigido

- **Cidade: entrar e curtir voltaram a funcionar depois de deixar a aba em segundo plano.** Depois de meio minuto com
  o Habblaud em outra aba ou janela, o personagem parava de mandar a posição ao Habblaud World: andava na tela, mas
  "Entrar" e curtir diziam para chegar mais perto da porta.

## [1.0.1] - 2026-10-16

### Corrigido

- **Cidade: as teclas voltaram a andar.** Na 1.0.0, com os popups de lançamento e a janela do Habblaud World na
  página, WASD, as setas e os atalhos do escritório paravam de responder mesmo com tudo fechado: um `<dialog>`
  fechado continua na página e era tomado por um modal aberto. Só os diálogos abertos contam agora.

## [1.0.0] - 2026-10-16

Por que 1.0: o escritório (salas, personagens, subagentes, uso por conta, terminal, timelapse, celular com login) está
estável há várias versões, e o Habblaud World chega inteiro: conta, personagem, prédio, cidade, visitas e o social
leve. Para atualizar: `git pull` e `npm run docker:up`.

### Habblaud World

A cidade online do Habblaud está no ar: cada Habblaud vira um prédio, aceso ao vivo enquanto os agentes trabalham, e
cada pessoa passeia pela cidade com um personagem. **Vem ligado por padrão**, apontando para `server.habblaud.com`;
**nada sai do computador até você criar a conta** e entrar, e `HABBLAUD_WORLD=0` desliga tudo (esconde até as
rotas). O acesso é liberado por lista de espera. O que pode sair e o que nunca sai está em
[`docs/world/privacidade.md`](docs/world/privacidade.md); o README tem a seção **Habblaud World** completa, nos quatro
idiomas.

- **Configurar e testar:** sem `HABBLAUD_WORLD_URL`, o servidor oficial (`https://server.habblaud.com`; o `npm run
  docker:up` e o log do servidor dizem "(padrão)"); definida, vale a definida (só `https://` ou `wss://`; recusada, o
  World fica desligado, com o motivo no log). `HABBLAUD_WORLD=0` desliga tudo, e `HABBLAUD_WORLD_DEV=1` aceita um
  servidor do mundo local sem TLS em `http://127.0.0.1:<porta>` (o `npm run dev` já aceita) ou, de dentro do Docker, em
  `http://host.docker.internal:<porta>`. O `docker-compose.yml` repassa as três variáveis e liga `host.docker.internal`
  ao host (`extra_hosts` com `host-gateway`, inofensivo no macOS), e o `npm run docker:up` termina dizendo se o World
  está ligado e para qual servidor. O build grava `dist/build.json` com o commit e se a cópia estava modificada (vai na
  primeira mensagem da conexão do prédio).
- **Janela própria:** o Habblaud World tem um botão só dele na barra do topo (o ícone de cidade, ao lado de
  Configurações; só aparece com o servidor do mundo configurado) e abre num modal só dele, fora das Configurações: o
  prédio em pixels, o estado da conta no cabeçalho e tudo o que segue num corpo rolável. O chip "no mundo" ao lado da
  versão, os popups de lançamento e o aviso "Enquanto você estava fora" abrem a mesma janela, na tela certa.
- **Conta:** na janela do Habblaud World. **Criar conta** (e-mail e senha de 12
  caracteres ou mais, o resumo do que sai e do que nunca sai do computador, a linha dos dados verdadeiros e o aceite
  obrigatório dos Termos de Uso e da Política de Privacidade; o desafio anti-robô é resolvido pelo próprio Habblaud) ou
  **Já tenho conta**; código de 6 dígitos com reenvio; **Esqueci a senha**; **Dispositivos** (até 3, com revogar) e
  sair. Na lista de espera, só o aviso, sem posição nem previsão, e o Habblaud aberto confere sozinho a cada 30 minutos
  se o acesso foi liberado. Tudo só pelo próprio computador: nunca pela porta do celular, e o que age pela conta só com
  o acesso local (a trava do terminal). O token do dispositivo fica em `~/.habblaud/world.json` (permissão 600; no
  Docker, no volume `/data`) e nunca vai ao navegador, ao snapshot, aos logs nem à URL.
- **Nome de jogador escolhido no cadastro (fica reservado na lista de espera):** o cadastro pede o nome de jogador
  (3 a 20 caracteres, único no mundo) junto com o e-mail e a senha, conferido na hora e, se já estiver em uso, com o
  aviso no próprio campo. Ele fica reservado para a conta enquanto espera na lista (a tela da espera mostra "Seu nome
  de jogador: X (reservado)") e vira o nome do personagem, que nasce com ele sem pedir o nome de novo (dá para trocar
  depois, uma vez a cada 30 dias); contas antigas, sem reserva, seguem escolhendo o nome ao criar o personagem.
  `docs/world/privacidade.md` passa a dizer que o servidor do mundo guarda, além do país, o IP do cadastro e o do
  último login com senha, para auditoria (só a administração vê; apagados com a conta; incluídos em "Baixar meus
  dados"), e nenhum outro.
- **Popups de lançamento:** três avisos em janela modal, por cima do escritório (e de Configurações). **Novidade:
  Habblaud World**, para quem ainda não tem conta, com o botão **Criar conta**: "Agora não" o traz de volta em 3 dias
  (no máximo 3 vezes), "Não mostrar de novo" encerra e, com a conta criada, ele não volta. **Você está na lista de
  espera**, logo depois do cadastro (ou ao abrir a página já na espera), uma vez por navegador. **Acesso liberado!**,
  quando chega a sua vez e o personagem ainda não existe, com **Criar personagem** levando direto à tela dele. Nenhum
  deles aparece pela porta do celular, no timelapse ou no modo demonstração.
- **Personagem:** nome de jogador, dica visual, o mesmo editor de aparência da gaveta do agente, 2 ou 3 traços de
  personalidade (os que não combinam ficam desabilitados) e uma frase de apresentação da lista; dá para criar ainda na
  lista de espera. Se a moderação trocar o nome, a seção pede um nome novo, que entra sem esperar os 30 dias.
- **Visibilidade do prédio:** ao vivo ou discreto, fechado a visitas, esconder o país, tokens (só em faixas), placar,
  compactações e **Avisar quando baterem na porta** (desligado por padrão).
- **Conta e dados** (nova tela da janela do Habblaud World): o interruptor **Avisar por e-mail antes de retirar
  meu prédio por inatividade**; **Baixar meus dados**, que salva `habblaud-world-dados.json` com o que o mundo guarda da
  conta (uma vez por dia); e **Excluir conta** em três etapas: o que some e quando (o prédio e o perfil na hora; a
  conta, os likes, os bloqueios, as denúncias feitas e os dispositivos do banco em 7 dias; dos backups, em até 30), a
  confirmação, que manda um código ao e-mail, e o código. Com a conta excluída (daqui ou de outro computador), a conexão
  do prédio fecha e o `world.json` some deste computador; a seção avisa que a conta foi excluída.
- **Seu prédio no mundo:** com o acesso liberado e o personagem criado, o cartão **Seu prédio** mostra se o prédio está
  conectado, reconectando, pausado ou fora do mundo (ou se ainda falta o personagem), quantos andares e agentes ele
  tem, quando saiu a última remessa e, se o mundo recusar uma remessa, o motivo. Quando o servidor do mundo para o
  prédio, o cartão diz por quê: **Atualize o Habblaud** (versão antiga), **Conectado em outro computador** (com
  **Trazer para este computador**), conta suspensa ou banida (com **Recorrer por e-mail**, que abre um e-mail para
  privacidade@habblaud.com com o id da conta no assunto) ou conta excluída. Um prédio marcado como **não verificado**
  mostra o selo e **Contestar por e-mail**, e o mundo em manutenção aparece como **Em manutenção** (o Habblaud tenta de
  novo sozinho, com espera). **Pausar** interrompe o envio na hora e apaga o prédio, guardando o lote; **Retomar**
  acende de novo. **Sair do mundo** (em dois cliques, com a diferença para a pausa ao lado) retira o prédio na hora e
  libera o lote; a conta e o personagem continuam, e **Voltar ao mundo** cria um prédio novo, em outro lote (sair em
  outro computador também vale aqui). **Ver o que foi enviado** abre o JSON exato da última remessa, com o horário, o
  tamanho em bytes, a resposta do mundo (com os bytes que ele contou) e um botão para copiar: é tudo o que saiu do
  computador. O tema escolhido em **Aparência › Tema do escritório** também vale para o prédio (e o tema guardado para o
  prédio vale para o escritório), e a barra do topo ganha o selo "🏙️ no mundo" / "⏸ pausado" / "⚠️ parado", que abre
  a seção (some na barra apertada e no celular).
- **O prédio sobe ao mundo:** com a conta liberada e o personagem criado, o Habblaud abre uma conexão (WebSocket) com o
  servidor do mundo e manda o prédio ao vivo: um andar por sala com alguém presente e, por agente, só um id aleatório,
  principal ou subagente, a ferramenta, o status, um nome sorteado e a aparência; mais o tema, as tarefas concluídas no
  dia em faixa, os tokens do prédio arredondados (desligável) e, se você ligar, as compactações. Os ids dos andares e
  dos agentes são aleatórios e trocam a cada 24 h (±6 h); caminhos, nomes de sala, títulos, atividades, modelo, branch,
  conta e nomes editados nunca saem. Manda ao mudar (no máximo uma vez a cada 5 s), reconecta sozinho com espera
  crescente (2 s a 60 s, também na manutenção do mundo) e para quando o servidor pede (conta suspensa, banida ou
  excluída, versão antiga, conectada em outro lugar). Agentes do modo demonstração nunca sobem. As tarefas e as
  compactações são contadas também com o prédio pausado ou sem conexão, e vão na remessa seguinte.
- **A cidade (botão Mundo):** com a cena disponível (`meta.world.scene.available`), o botão **Mundo** ao lado do
  Timelapse troca o escritório pela cidade do Habblaud World, em pixel art 3/4 no mesmo estilo: quarteirões de 6 lotes
  com calçada, meio-fio, postes, árvores, faixas de pedestres e a praça central com a fonte, os bancos e o totem; lotes
  vazios viram jardins (parque, lago, pomar, café). Cada prédio tem a altura dos projetos abertos (até 12 andares
  desenhados, com placa "+N" acima disso), janelas acesas na proporção dos agentes trabalhando e piscando em âmbar as de
  quem espera, o tema do dono (abóboras, teias e morcegos no Halloween; neve, luzes, festão e árvore no Natal), tudo
  apagado com a tabuleta "Fechado" quando o prédio está fora, cor e acabamento pela semente do lote e a placa com a
  bandeira, o nome do dono e os ❤️ likes. A fileira de baixo de cada quarteirão mostra a fachada com a vitrine e a
  porta; a de cima, com a porta virada para o norte, mostra o telhado com a marquise da entrada e os fundos. À noite os
  postes e as janelas acendem. Anda com setas/WASD (Shift corre) ou clicando (o A* do escritório); a câmera segue, com o
  zoom de sempre e afastando até ver uns 200 prédios; perto de uma porta aparece **Entrar (E)** (veja "Visitar um
  prédio", abaixo). Passar o mouse num prédio abre o cartão (dono, país, estado, andares até "24+", agentes trabalhando,
  esperando e à toa ou "modo discreto", likes, "no mundo desde"); clicar num jogador abre o perfil (personagem, país,
  traços, frase, prédio e likes recebidos). Os outros jogadores andam suaves, um pouco atrás, no ritmo em que as
  posições chegam (5 por segundo para os 20 mais perto, 2,5 para os outros), com o nome em cima; quem para em cima de um
  banco aparece sentado (você também), e ausente o seu personagem fica parado onde está. O minimapa no canto mostra os
  quarteirões em volta, mais acesos quanto mais prédios ligados, e leva a câmera até onde você clicar. Esc ou
  **Escritório** voltam, e reabrir a cidade volta exatamente onde você estava (o personagem, a câmera e o zoom, sem
  piscar); Configurações continua aberta na cidade, e o escritório para de desenhar enquanto isso. A cena é carregada só
  quando abre. **Pausado ou fora do mundo, seu prédio fica apagado, mas você pode andar pela cidade**: com a cena
  aberta, a conexão leva só a primeira mensagem, o sinal de vida e os comandos da cena, nunca o pacote do prédio, e
  fecha junto com a cena. Conta banida, suspensa ou excluída (ou o prédio parado por versão antiga ou por outro
  computador): o botão Mundo some; ele também só aparece pela página do próprio computador (nunca pela porta do celular
  nem sem o acesso só local).
- **A cidade pelo servidor local:** com a cena aberta, o Habblaud pede ao servidor do mundo o pedaço da cidade em volta
  do seu personagem (`view`) pela mesma conexão do prédio e repassa ao navegador por `GET /api/world/stream` (SSE: o
  estado inteiro ao abrir, depois cada mudança na ordem); fechada a cena, avisa (`view.off`) e nada mais desce. Prédios
  por chunk com revisão (um salto pede a área de novo), jogadores por perto, minimapa e a sua posição ficam só em
  memória. Os comandos do personagem (`POST /api/world/cmd`: andar, perfil, entrar e sair de um prédio e os do social
  leve) são conferidos campo a campo, no máximo 5 lotes por segundo e só o último passo de cada lote; no máximo 4 abas
  com a cidade. Só pelo próprio computador e só pela própria página (nunca por outro site). A geometria da cidade
  (lotes, quarteirões, portas, chunks e o que é caminhável) fica em `shared/world/city.ts`, a mesma do servidor do
  mundo. O seu personagem entra na rua na posição que o servidor do mundo validou (na calçada da sua porta ou na praça).
- **Visitar um prédio:** a até 2 tiles da porta de um prédio, **Entrar (E)** leva para dentro: o escritório do dono como
  ele vê o dele, com o tema dele, as salas com os nomes fictícios do dia ("Projeto Ipê", "Projeto Jade"...) e os agentes
  no status de agora (digitando, de mão levantada, de olho no terminal ou à toa, com a vida social simulada no seu
  navegador), mudando na hora a cada pacote do dono. Você entra pelo elevador com o seu personagem e o crachá de
  **visitante** e anda com o teclado ou clicando (sem sentar nas mesas). A faixa do topo diz de quem é o prédio, quantos
  andares e agentes e se está em modo discreto (salas vazias, com a luz acesa) ou apagado (pausado: tudo escuro); o
  painel ao lado lista as salas e os agentes (nome, papel, ferramenta e status; clicar abre um cartão com isso e nada
  mais). Nada do que vem do mundo tem horário, então lá dentro não existe pipoca, teia, cronômetro nem "espera há X".
  **Sair** pelo botão, pelo Esc ou pelo elevador da recepção volta para a calçada em frente à porta. No painel,
  **Curtir** (com o total; de dentro, sem a distância da porta) e **Deixar um carimbo** (um dos 8 carimbos da portaria,
  um por prédio por dia); o quadro de cortiça da recepção mostra o carimbo que você deixou hoje e, no seu próprio
  prédio, os do "Enquanto você estava fora". Prédio fechado a visitas, cheio (20 visitantes), bloqueado ou longe demais
  dá um aviso na tela. Nada que age no escritório existe na visita (nem terminal, gaveta, feed, avisos, pedidos de
  permissão, mensagens, Meu dia, timelapse, editor ou renomear sala): ela roda num mundo à parte, que só fala com
  `/api/world/*`, e nenhum passo seu lá dentro sai do computador. As moedinhas da vida social dos agentes visitados
  ficam numa chave à parte e somem ao sair. **Ver como os outros veem** (no cartão **Seu prédio** e na porta do seu
  prédio) entra no seu próprio prédio. **Para o dono:** o selo do topo ganha "👀 N" e o cartão **Seu prédio**, "N
  visitantes agora" (só a contagem, nunca quem); o primeiro visitante de cada conexão dá o aviso "Alguém entrou no seu
  prédio", desligável em **Habblaud World › Avisar quando alguém visitar**. Pelo servidor local, o
  stream da cena repassa o interior (`building`, `building.patch` com a revisão conferida e `resync {building}` num
  salto) e os visitantes (`visitors`, também em `meta.world.building.visitors`).
- **O social leve, sem nenhum texto livre:** na cidade, **L** (ou o botão ❤️ que aparece perto da porta, até 4 passos)
  curte um prédio, e o coração voa até a placa, cujo contador pula; **G** abre a roda com os 10 cumprimentos (teclas 1–9
  e 0, setas ou toque), para quem acabou de te cumprimentar, quem está no cartão ou quem está mais perto, com balões de
  5 s sobre as cabeças (um não cobre o outro) e "G para responder" quando alguém te cumprimenta; **K** bate na porta de
  quem aceita (até 2 passos). O cartão do jogador ganha **Cumprimentar**, **Bloquear** (em dois cliques: vocês deixam de
  se ver) e **Denunciar** (motivos fixos, "Denúncia enviada"); o do prédio, **Curtir**, **Bater**, o código do prédio e
  o selo "não verificado". No minimapa, **Ir para HB-XXXX** e **Visitar um prédio aleatório**, com um fade enquanto o
  personagem vai até a calçada da porta. Na praça, o termômetro da meta coletiva da semana ("10 mil horas de agentes
  trabalhando") e a placa da prefeitura (os prédios acesos e "a cidade consumiu ≈ X esta semana", só com 10 prédios ou
  mais); batida a meta, 20 s de fogos (às vezes em forma de coração) e, para todos, bandeirinhas com lampadazinhas e o
  enfeite da estação. Nas fachadas, o medidor de tokens do dia ao lado da porta, o letreiro com 5 intensidades pela
  faixa da semana (de apagado a neon com faíscas) e confete quando um prédio termina o turno. No celular, os botões
  ficam no canto, só com os ícones. **No escritório:** o chip da barra ganha "❤️ N hoje"; ao conectar, o cartão
  **Enquanto você estava fora** (visitas, likes e os carimbos deixados na portaria, sem quem) aparece no canto e também
  em **Seu prédio**, com o código do prédio para mandar a um amigo; **Avisar quando baterem na porta** (Visibilidade,
  desligado por padrão) mostra "Alguém bateu na porta do seu prédio"; **Habblaud World › Bloqueados**
  lista quem você bloqueou, com **Desbloquear**. **Pelo servidor local:** `POST /api/world/summary/seen` e
  `/api/world/unblock`, e os comandos `like`, `unlike`, `greet`, `block`, `unblock`, `report`, `stamp`, `teleport`,
  `knock` e `summary.seen` na cena, conferidos campo a campo.
- **Rotas locais** (`/api/world/*`, só pelo próprio computador): a conta (cadastro, código, entrar, sair, reenviar,
  trocar a senha, personagem, visibilidade com o aviso de inatividade opcional, dispositivos); o prédio
  (`POST /api/world/pause` e `/resume`, que param o envio antes de responder; `/leave`, que só responde depois de o
  servidor do mundo retirar o prédio; `/join`, que pede a volta antes de reconectar; `PUT /api/world/theme`, com o
  automático virando o tema do dia; `GET /api/world/last-uplink`, a última remessa guardada em
  `~/.habblaud/world-last-uplink.json`, permissão 600); e a conta e os dados (`POST /api/world/delete-account` e
  `/delete-account/confirm`, que só responde depois de fechar o prédio e apagar o `world.json`; `GET /api/world/export`,
  o JSON da conta como anexo, só pela própria página). Uma retomada que o servidor do mundo não confirmou tenta de novo
  com a espera da reconexão. O status do World e o snapshot (`meta.world.building`) trazem o resumo do prédio:
  conectado, pausado, fora do mundo, parado, andares, agentes e a última remessa.
- **Protocolo aberto e transparência:** `shared/world/protocol.ts` e `schema.json` definem tudo o que o Habblaud troca
  com o World (a Fase 4 acrescenta os avisos da porta, os visitantes do dono e o `resync` do prédio; a Fase 5, os
  nomes do social leve: carimbos, metas da cidade, likes do dia, o resumo "enquanto você estava fora", bater na porta e
  o código do prédio; a Fase 6, o `goodbye` `deleted`, o erro `maintenance`, a recusa `implausible` do pacote, o
  `notifyInactivity` da visibilidade, o selo `unverified` do prédio e os formatos da exclusão e da exportação); as
  regras do nome de jogador, os 14 traços, as 20 frases de apresentação, os 10 cumprimentos e os 60 nomes fictícios de
  andar ("Projeto Ipê", "Projeto Jade"...) ficam em `shared/world/`. `docs/world/privacidade.md` lista cada campo do
  pacote e da conexão, com um teste que confere a página contra o `schema.json`; os testes da projeção conferem cada
  chave e que nenhum texto do escritório aparece no pacote. O aviso sobre dados verdadeiros, para pessoas e agentes de
  IA, está no `CLAUDE.md`, no `AGENTS.md`, no `shared/world/README.md` e nos arquivos do World, e o `CONTRIBUTING.md`
  tem a regra de revisão de PRs que mexem nele.
- **Modo demonstração:** `?mock=1&world=logged_out` (ou `waiting`, `approved`) simula o servidor (o código é 123456),
  com o prédio e a remessa de exemplo de `docs/world/privacidade.md`; `?mock=1&world=approved&scene=city` abre uma
  cidade de mentira (20 prédios, o seu no lote (3,1), 5 pessoas andando e uma sentada num banco da praça; `&perf=N`
  enche N lotes), com prédios para visitar (ao vivo, discreto e apagado) e o social leve (bots que se cumprimentam e
  respondem, a meta a 80 % e, com `&fireworks=1`, um botão de teste dos fogos). `npm run shots:world` refaz as capturas
  `docs/screenshots/world-predio.png`, `world-enviado.png`, `world-cidade.png`, `world-cartao.png`, `world-visita.png`,
  `world-visita-painel.png`, `world-social.png` e `world-praca.png`.

### Corrigido

- Uma sessão que morreu sem limpar o registro (crash, terminal fechado, reinício do computador) não deixa mais uma
  sala com o agente parado quando o PID dela é reaproveitado por outro processo (no Windows, muitas vezes um
  `svchost`): o Habblaud confere o início real do processo contra o do registro.
- Em inglês, espanhol e francês, trechos que ficavam em português passam a ser traduzidos: a contagem regressiva dos
  cartões de uso ("em 4 h"), a dica dos itens do feed, o ranking das maiores esperas em "Meu dia", os contadores
  filtrados do histórico de sessões e da lista de subagentes e o "com" / "e" das rodas da vida social.
- O mod do Claude Code fala o idioma de `HABBLAUD_LANG` (no ambiente do Claude Code): o aviso embaixo do prompt, o
  `/habblaud` e as mensagens de fora do ar. Sem a variável, continua em português.

### Mudado

- Com uma conta só do Claude Code (e sem atalho no shell), ela se chama **Claude Code**, como a do Codex se chama
  Codex, no lugar de "Conta A". Com várias contas, continua "Conta <atalho>"; `HABBLAUD_ACCOUNTS` continua mandando.

## [0.11.0] - 2026-10-13

Para atualizar: `git pull` e `npm run docker:up` (ele também atualiza o mod do Habblaud nas contas). O acesso pelo
celular é opcional e fica desligado até você rodar `npm run remote:setup`; o passo a passo está no README, em
"Celular com login e HTTPS". O Novo agente precisa de `HABBLAUD_PTY=1` no `.env`.

### Adicionado

- **Celular com login e HTTPS (opcional, desligado até configurar):** `npm run remote:setup` pergunta usuário, senha
  (guardada só como hash scrypt no `.env`), um nome para o endereço (`https://<nome>.local`) e, se quiser, um endereço
  próprio (ex.: `meuclaude.home`). Ele cria uma CA local e o certificado do servidor e deixa o anúncio do
  `<nome>.local` rodando como serviço. O celular entra numa **segunda porta** (443 se estiver livre, senão 4748), que
  só é publicada depois do setup: toda requisição nela exige login, e por padrão o celular **aprova e recusa pedidos
  de permissão**; mensagens, terminal (com as **Entregas**: o que cada agente terminou, com resumo e anexos) e o
  Novo agente só com `HABBLAUD_REMOTE_ALLOW`. A porta 4747 continua só no computador e sem login. **Configurações ›
  Acesso pelo celular › Sair** encerra o login daquele aparelho (uma cópia do cookie também deixa de valer). Contribuição de
  @jasminaladdn (#96).
- **Novo agente (botão + na barra do topo, opt-in com `HABBLAUD_PTY=1`):** começa uma sessão do Claude Code em
  segundo plano no computador (`claude --bg`), na pasta escolhida (os projetos recentes vêm sugeridos), com o pedido
  escrito e anexos; ela aparece no escritório e recebe mensagens e permissões pelo Habblaud. Numa pasta que o Claude
  Code ainda não conhece, abre a tela de sessão nova do app do Claude preenchida. No Docker, quem começa é o auxiliar
  do host (`npm run codex:bridge`, que agora roda também sem o Codex). Pelo celular, também precisa de `spawn` em
  `HABBLAUD_REMOTE_ALLOW`.
- **Ditado** no Novo agente e na caixa de mensagem: o navegador grava e o **Whisper local** transcreve (`whisper-cli`
  + `ffmpeg` + um modelo multilíngue); a voz não sai do computador. Sem eles, o botão não aparece.
- **Espera de até 24 h pelo escritório:** `HABBLAUD_PERMISSION_TIMEOUT` aceita até 86400 s (antes 1800, e o plugin
  cortava em 330 s). O padrão continua 5 min. Numa espera longa, sem nenhuma página que responda por 5 min (e sem o
  celular com login configurado para responder), o pedido volta ao terminal.
- **Mensagens para sessões do app desktop do Claude:** o plugin `habblaud-mensagens` também pergunta ao Habblaud nas
  sessões com `CLAUDE_CODE_ENTRYPOINT=claude-desktop` (antes só nas que tinham terminal na tela).
- Pedido esperando sem botões no escritório (o hook já devolveu ao terminal, ou a sessão abriu sem o plugin): o
  rodapé do terminal diz para responder no Claude Code (ou no Codex).

### Segurança

- Na porta remota, quem separa "do próprio computador" de "da rede" é a porta em que a conexão chegou, nunca o
  cabeçalho Host. As rotas dos hooks, dos plugins e do auxiliar do host, o terminal interativo, o editor de
  personagem e renomear salas nunca valem por ela, nem com login.
- A CA local só assina `localhost`, nomes `.local`, o endereço próprio e IPs de rede privada (`nameConstraints`
  crítico): mesmo com a chave vazada, um certificado para outro site é recusado. A chave nunca vai para o container.
- Sessão em cookie `HttpOnly`, `SameSite=Strict` e `Secure`, assinado com HMAC (trocar a senha derruba todas). Uma
  conferência de senha por vez, contada antes do scrypt; depois de 5 senhas erradas seguidas, cada tentativa espera
  de 1 s a 5 min.
- No Docker, o auxiliar do host só lê arquivos de entrega de pastas de projeto conhecidas (as que o Claude Code tem em
  `<conta>/projects`), da pasta temporária e dos anexos, e nada com cara de segredo. Arquivos e ditado usam rodadas
  com espera (o servidor só responde quando chega trabalho), em vez de perguntar a cada meio segundo.

### Corrigido

- Sessão que troca de worktree (ou de pasta) no meio do caminho continua aparecendo como é: o agente e os
  subagentes mudam para a sala nova e a atividade segue. Antes, o escritório congelava na sala antiga, sem atividade
  nem subagentes, até reiniciar o Habblaud.
- Celular: tocar num campo de texto não dá mais zoom (o Safari do iPhone amplia campos com letra menor que 16 px).
- No timelapse, os avisos do canto ficam acima da barra de reprodução, em vez de cobrir a linha do tempo e os botões.
- Com muitas contas ou a janela estreita, os cartões de uso vão para uma segunda linha da barra superior, em vez de
  cobrir os botões da direita (zoom, Meu dia, Configurações, Ajuda).
- No celular (até 480 px), a barra superior não corta mais o logo e o botão do painel lateral: os
  contadores descem para a linha dos cartões de uso.
- "Meu dia" no celular: o seletor Demonstração | Dados reais não sai mais da tela (em francês, nem a 390 px).
- Dois pedidos de permissão do mesmo agente no mesmo instante: o detalhe do mais novo não diz mais que há outro
  pedido esperando atrás dele.
- "Meu dia": o limite de 1.000 esperas por dia vale também quando todas estão abertas (antes a lista e o arquivo do
  dia cresciam sem teto).
- Um arquivo de conversa reescrito no mesmo lugar (em vez de só crescer) volta a ser lido do começo; antes o
  conteúdo novo era ignorado ou lido a partir do meio.

## [0.10.0] - 2026-10-13

Para atualizar: `git pull` e `npm run docker:up`. A interface segue o idioma do navegador (ou Configurações › Idioma).
Os textos que o servidor monta continuam em português; para outro idioma, defina `HABBLAUD_LANG` (`en`, `es` ou `fr`)
no `.env` antes do `docker:up`. Em outubro, o tema automático já deixa o escritório no clima de Halloween; para o
visual de sempre, escolha **Nenhum** em Configurações › Aparência.

### Adicionado

- **Temas do escritório** em Configurações › Aparência: decoração em pixel art (árvores com presentes, guirlandas e
  neve nas janelas no Natal; abóboras, fantasmas, teias e morcegos no Halloween), luzes, tapetes e acessórios nos
  personagens. **Automático**, o padrão, segue o calendário: Halloween de 1º a 31 de outubro e Natal de 1º de
  novembro a 26 de dezembro (no resto do ano, o visual de sempre). **Nenhum** deixa o visual de sempre o ano todo, e
  **Natal** e **Halloween** fixam um tema. A escolha fica salva no navegador.
- **Interface em inglês, espanhol e francês.** Os textos passam por `tr()` (`shared/i18n.ts`), com o português como
  língua de origem: um texto sem tradução continua em PT. A interface segue o navegador e pode ser fixada em
  **Configurações › Idioma**. Os textos montados pelo servidor (atividades, avisos, terminal, logs e scripts de
  instalação) seguem `HABBLAUD_LANG` (`pt-BR`, `en`, `es` ou `fr`) e, sem ele, o idioma do sistema, menos o inglês
  (muita máquina e todo container vêm em inglês por padrão): para o servidor em inglês, `HABBLAUD_LANG=en`.
  `npm run i18n:check` lista os textos ainda sem tradução. O francês veio da comunidade (#67).
- **README em inglês**, com versões em português (`README.pt-BR.md`), espanhol e francês, e a linha de idiomas no
  topo de cada um.

## [0.9.0] - 2026-10-13

Para atualizar: `git pull` e `npm run docker:up`. O terminal interativo vem desligado e só funciona fora do Docker:
`npm install`, `npm run build` e `HABBLAUD_PTY=1 npm start` (leia antes o aviso em "Privacidade e segurança" no
README).

### Adicionado

- **Terminal interativo (opt-in, `HABBLAUD_PTY=1`):** o Claude Code de verdade numa janela do escritório, com abas para
  os agentes do mesmo projeto. **Nova sessão** abre um Claude Code na pasta da sala; **Assumir daqui** encerra a sessão
  aberta noutro terminal e continua a mesma conversa aqui (`claude --resume`); **Encerrar** e o X das abas fecham a
  sessão, aqui ou noutro terminal. Só para sessões do Claude Code (nem Codex nem demo). Antes de encerrar um processo de
  fora, o Habblaud confere que o PID ainda é aquele Claude Code. Usa `node-pty` e `@xterm/headless` (dependências
  opcionais); a tela volta inteira ao reconectar ou trocar de aba, com os modos que o Claude ligou. Ao iniciar, abre
  um terminal de teste: se o `node-pty` ou o `claude` não funcionarem, o recurso fica desligado, com o motivo no log
  (no macOS, antes ele corrige a permissão de execução que falta no `spawn-helper` do `node-pty` 1.1.0).
- **Abas e atalho do terminal:** a janela de terminal ganhou abas com os agentes principais do mesmo projeto (com o
  começo do que cada um faz), e a lista lateral, um atalho ao lado de cada agente que abre o terminal dele. Com um
  terminal aberto, clicar noutro agente da lista troca a janela para o dele. Valem também para o terminal ao vivo, com
  o interativo desligado.

### Corrigido

- Mensagem mandada pelo escritório não vai mais para a conversa errada: se o agente trocar de conversa (`/clear`,
  `/resume` ou outro thread no Codex) antes de buscá-la, ela falha com o motivo em vez de entrar na conversa nova.
- As tarefas antigas e seus estados são preservados ao recuperar sessões com histórico longo que ganharam novas tarefas.
- O detalhe da atividade não mostra mais o segredo de webhooks (Slack, Discord e Telegram) nem de tokens `npm_` e
  `hf_` colados num comando.
- Mensagens ao Codex no Docker agora são entregues uma por vez por sessão e confirmadas individualmente, reduzindo
  falhas prematuras e reenvios duplicados.
- Listas de tarefas malformadas do Claude Code não interrompem a leitura; o escritório preserva as demais atividades
  do mesmo lote, inclusive nos subagentes.
- Uma imagem do Codex gravada no Windows (disco `C:` ou pasta de rede `\\servidor\...`) aparecia com o caminho
  errado na atividade e no terminal (`/C:/...`, ou a pasta sem o servidor). Agora o caminho é o do arquivo de origem.
- Salvar um personagem ou voltar ao sorteio não fecha mais outra edição aberta enquanto a resposta chega, nem mostra
  nela um erro da edição anterior.
- Uma linha enorme numa conversa, ou uma linha que nunca fechava, ficava inteira na memória e a leitura
  ia ficando mais lenta. Uma linha acima de 8 MB agora é ignorada, e o Habblaud segue na linha seguinte.
- Sessões do Codex revertidas passam a mostrar o turno atual no escritório e no terminal, mesmo quando o arquivo da
  conversa anterior continua no disco.
- No timelapse, a linha do tempo do agente deixa de mostrar o que aconteceu depois do momento reproduzido quando se
  volta no tempo. Uma resposta de histórico que ainda estava a caminho também não entra durante o replay.
- No timelapse, os tempos dos painéis acompanham a reprodução e ficam parados ao pausar, junto com o escritório e o
  selo do replay.
- O feed pausado guarda só os 50 eventos mais recentes e libera os dados de sessões antigas, mantendo a contagem de
  novidades.
- No timelapse, as setas no controle de velocidade passam a trocar a velocidade, em vez de mover a câmera do escritório.
- O escritório evita conexões ao vivo duplicadas e libera os recursos de rede e fontes ao ser fechado.
- `usage:install`, `hooks:install`, `mod:install` e `codex:install` param quando o arquivo de configuração muda
  no meio da instalação, em vez de apagar essa edição (ela também sumia do backup). Rode o comando de novo; o
  backup passa a ser o arquivo que foi substituído.

## [0.8.0] - 2026-10-09

Para atualizar: `git pull` e `npm run docker:up`. Renomear salas e editar o personagem funcionam só pelo próprio
computador (a mesma trava do terminal). Os nomes das salas ficam em `rooms.json` e os personagens em `names.json`, na
pasta de dados do Habblaud; voltar para a 0.7 faz os personagens escolhidos sumirem na primeira gravação.

### Adicionado

- A lista lateral e a dica do personagem mostram o título da sessão (nos subagentes, a tarefa) embaixo do nome. Na
  lista, o agente principal parado há 1 minuto ou mais mostra **ocioso 12 min** no lugar de "Principal"; na dica, o
  estado vem com há quanto tempo ele está assim (**há 12 min**).
- **Janelas móveis:** o terminal e a gaveta do agente se soltam do lugar arrastando pela barra, mudam de tamanho por
  qualquer borda ou quina e voltam ao lugar com um duplo clique na barra. O terminal ganha o botão **Expandir na tela
  toda**. Posição e tamanho ficam guardados no navegador; em tela estreita tudo continua fixo. Solta, a gaveta deixa de
  reservar a lateral do escritório.
- **Reordenar a lista lateral:** arrastar a linha de um agente principal muda a ordem dos agentes da sala, e arrastar
  o cabeçalho de uma sala muda a ordem das salas (no prédio elas ficam onde estão). A ordem fica guardada no
  navegador; a dos agentes vai pela sessão do Claude Code e sobrevive a retomar a sessão.
- **Renomear sala:** botão direito numa sala (na lista lateral ou no escritório) abre um campo para dar outro nome a
  ela; vazio volta ao nome da pasta. O nome fica no servidor (`rooms.json`, na pasta de dados do Habblaud), por pasta:
  vale em qualquer navegador e sobrevive a reinícios. Na gaveta da sala, um lápis ao lado do nome abre o mesmo campo.
  Só pelo próprio computador; as salas de demonstração não mudam.
- **Editar o personagem de um projeto.** Nos detalhes do agente principal, o lápis ao lado do nome abre um editor
  com o nome, **Sortear** e as peças (pele, cabelo, barba, olhos, roupa, sapatos e acessório), com prévia. A escolha
  vale para o projeto: a próxima sessão na mesma sala chega com o mesmo personagem, e **Voltar ao sorteio** desfaz.
  Só funciona pelo próprio computador, como o terminal.

### Alterado

- A linha do tempo do agente mostra os 15 itens mais recentes, com **Mostrar mais** (mais 15 a cada clique, até
  os 200 guardados) e **Mostrar menos** (volta aos 15). Antes eram 80 de uma vez.

### Corrigido

- No Windows, as mensagens ao Codex procuravam `codex` no PATH e achavam o script que o npm instala ao lado do
  executável: o Habblaud dizia que as mensagens estavam ligadas, mas cada entrega falhava, porque o script não roda
  sem shell. Agora a busca é pelo `codex.exe`. Com o Codex instalado só pelo npm, aponte `HABBLAUD_CODEX_BIN` para um
  `codex.exe`.
- No Windows, o comando de statusline que já existia antes do `npm run usage:install` (o Habblaud o guarda e
  continua rodando) era executado pelo `cmd.exe`, e o que funcionava no Claude Code (aspas simples, variáveis, pipes)
  quebrava. Agora ele roda no Git Bash, como no Claude Code: o de `CLAUDE_CODE_GIT_BASH_PATH` ou o da instalação do
  Git. Sem o Git Bash, continua no `cmd.exe`.
- No Windows, os instaladores (`usage:install`, `hooks:install`, `codex:install` e `mod:install`) mostravam os
  caminhos da pasta do usuário por inteiro (`C:\Users\...`) em vez de `~/...`.
- A suíte de testes (`npm test`) passa no Windows: os testes que supunham caminhos, shell ou permissões do Linux e do
  macOS agora valem nos três sistemas, e os poucos que dependem de algo que o Windows não tem são pulados nele.

## [0.7.0] - 2026-10-09

Para atualizar: `git pull` e `npm run docker:up` (o Codex aparece sozinho, se houver uma pasta `~/.codex`). Para ver o
Codex ao vivo e aprovar pelo escritório: `npm run codex:install` e aprove os hooks do Habblaud em `/hooks` no Codex
(reinicie o Codex antes, se ele estava aberto). Com o Habblaud no Docker, para mandar mensagens ao Codex deixe
`npm run codex:bridge` rodando no Mac.

### Adicionado

- **Codex no escritório.** As sessões do Codex da OpenAI (a CLI `codex` e o app) entram no escritório como as do
  Claude Code: cada projeto é uma sala (a mesma do Claude Code, quando os dois estão no mesmo projeto), cada sessão um
  personagem com o selo **CODEX**, com atividade, subagentes, terminal, histórico, uso de 5 horas e semanal (com a
  idade dos números e "sem cota" quando acabam os créditos) e o Meu dia (só tokens: o Codex não informa custo). Sem
  instalar nada, o Habblaud lê os arquivos do Codex (`~/.codex`, `CODEX_HOME` ou `~/.codex*`; `HABBLAUD_CODEX_DIRS`
  escolhe as pastas e `HABBLAUD_CODEX=0` desliga). Uma sessão entra com a primeira mensagem, que é quando o Codex diz
  a pasta do projeto (uma CLI aberta e ainda sem conversa não aparece). No Docker, só `sessions/`,
  `archived_sessions/` e `thread-writer-locks/` são montadas, somente leitura.
- **Codex ao vivo e aprovar pelo escritório:** `npm run codex:install` acrescenta os hooks do Habblaud no
  `~/.codex/hooks.json` (com backup; os hooks de outros apps ficam no mesmo lugar) e, depois de aprová-los em `/hooks`
  no Codex, a atividade é a de agora (e não só quando cada passo termina) e os pedidos de aprovação esperam a sua resposta no
  escritório por até 25 s (`-- --espera <s>`) antes de irem ao terminal. `codex:status` confere e `codex:uninstall`
  tira.
- **Mensagens ao Codex** pela mesma caixa **Mandar mensagem**, via `codex queue` (entram quando a sessão termina o que
  está fazendo). No Docker, deixe `npm run codex:bridge` rodando no Mac.

### Alterado

- Uma pasta do Codex nunca vira conta do Claude Code, nem listada em `HABBLAUD_CLAUDE_DIRS` ou `CLAUDE_CONFIG_DIR`; o
  servidor e o `docker:up` avisam.
- Com quatro contas ou mais, os cartões de uso do topo ficam mais estreitos e os botões de zoom somem até 1700 px de
  largura, para não invadir os botões da direita.

## [0.6.0] - 2026-10-09

Para atualizar: `git pull`, `npm run docker:up` e `npm run mod:install` (traz o plugin de permissões novo e o de
mensagens); nas sessões já abertas, `/reload-plugins`.

### Adicionado

- **Responder as perguntas do agente pelo escritório.** Quando o agente faz uma pergunta (`AskUserQuestion`), o cartão
  de perguntas mostra cada uma com as opções e as descrições: escolha uma (ou várias, quando a pergunta deixa),
  escreva a sua em "Outro" ou recuse. Como nas permissões, o diálogo continua no terminal e vale o que você responder
  primeiro; a tecla `P` e o contador "precisam de você" também levam às perguntas. Precisa do plugin
  `habblaud-permissoes` desta versão.
- **Mandar mensagens aos agentes pelo escritório.** Os detalhes de cada agente principal ganham a seção "Mandar
  mensagem": o texto entra na sessão como se você tivesse digitado no terminal dela (com o agente ocupado, entra
  quando ele terminar o turno), e a caixa mostra se a mensagem está na fila, foi entregue ou não. Vem de um plugin
  novo, `habblaud-mensagens` (Claude Code 2.1.287+), instalado pelo `npm run mod:install` (`-- --sem-mensagens` deixa
  de fora); o `npm run docker:up` não o instala sozinho, só avisa. Segue a trava do terminal (só acesso local) e
  `HABBLAUD_MENSAGENS=0` desliga. Leia o aviso em "Privacidade e segurança" no README: qualquer programa desta máquina
  consegue mandar mensagem às sessões que têm o plugin.

### Alterado

- **O terminal (tecla `T`) aceita digitação.** Deixou de ser "somente leitura": nos agentes principais, o rodapé
  virou a caixa de mensagem (`Enter` manda, `Shift+Enter` quebra a linha). Subagentes e sessões do histórico continuam
  só para ler.
- `npm run mod:install`, `mod:status` e `mod:uninstall` cuidam também do plugin `habblaud-mensagens`, e o
  `mod:status` diz se o Habblaud está com as mensagens ligadas.

## [0.5.0] - 2026-10-09

### Adicionado

- O cartão "Precisa de você" mostra as perguntas do `AskUserQuestion` completas, com as opções e as descrições
  (até 4 perguntas, com 6 opções cada). É só para ler: a resposta continua sendo dada no Claude Code.
- Verificação automática no GitHub (Actions): a cada push na `main` e a cada pull request, o projeto roda
  `typecheck`, testes e build no Node 22.12, a versão mínima que o `package.json` declara.

### Corrigido

- Quando um arquivo de transcript era apagado e outro, maior, era criado no lugar, o Habblaud podia não perceber a
  troca: alguns sistemas de arquivos reaproveitam o número (inode) do arquivo apagado, e só o inode era comparado.
  Agora também contam o momento de criação do arquivo (quando o sistema o informa) e o começo dele, e a leitura
  recomeça do início do arquivo novo.
- No Windows, com o Node 23 até o 24.19, o hook do plugin `habblaud-permissoes` caía ao sair (código 0xC0000409,
  um bug do Node: nodejs/node#56645) logo depois de receber a resposta do escritório. A decisão chegava antes da
  queda, mas sem decisão (como em "Responder no terminal") a sessão podia registrar um erro do hook. Agora o hook
  sai sem cair.
- O `npm install` alterava o `package-lock.json` (o do repositório estava desatualizado em relação ao
  `package.json`), e por isso o `git pull` da versão seguinte parava com "Your local changes … would be
  overwritten". Agora o arquivo fica igual. Quem já tem a alteração roda uma vez `git checkout -- package-lock.json`
  antes do `git pull`.
- No Windows, o mod não gravava o uso de 5 horas e semanal quando o `HOME` não estava definido (o normal fora do Git
  Bash): agora usa o `USERPROFILE`. E um `CLAUDE_CONFIG_DIR` com `\` (ex.: `C:\Users\voce\.claude-conta2`) virava um
  nome de arquivo inválido; agora dá a mesma conta, inclusive com o Habblaud no Docker.

## [0.4.0] - 2026-10-08

### Alterado

- **O CodeTown agora se chama Habblaud.** O nome muda em toda parte: interface, logotipo, placa da recepção, totem da
  entrada, prévia de link, repositório (`github.com/marmottajr/habblaud`), marketplace e plugins do Claude Code
  (`habblaud` e `habblaud-permissoes`, com o comando `/habblaud`), variáveis de ambiente (`HABBLAUD_*`), pasta de
  estado (`~/.habblaud`) e Docker (container e imagem `habblaud`, volume `habblaud-data`).
- Para quem vem do CodeTown: rode `npm run mod:install` uma vez (troca o marketplace e os plugins antigos pelos novos
  em cada conta) e `npm run docker:up` (tira o container antigo e copia os nomes, a linha do tempo e as estatísticas
  do volume `codetown_codetown-data` para o novo, sem apagar o antigo). A pasta `~/.codetown` e as preferências e
  moedinhas guardadas no navegador passam para os nomes novos sozinhas. As variáveis `CODETOWN_*` não valem mais:
  renomeie para `HABBLAUD_*` no `.env` (o servidor e o `docker:up` avisam). Detalhes no README, em
  "Vindo do CodeTown".

## [0.3.2] - 2026-10-08

### Corrigido

- Quando um terminal fechava e a sala dele era desmontada, ficava um jardim no meio do prédio, entre salas. Agora a
  sala mais distante se muda para a vaga: é montada lá, ainda apagada; o primeiro a chegar acende a luz e cada um
  volta para a mesma mesa. O endereço antigo apaga e é desmontado, e o prédio encolhe. Uma sala que abre ocupa a
  primeira vaga livre, e a carga inicial já vem sem buracos.
- Quem estava a caminho de algo que deixou de existir, como o bebedouro de uma coluna do corredor que sumiu quando o
  prédio encolheu, era teletransportado. Agora muda de plano e segue andando.

## [0.3.1] - 2026-10-08

### Corrigido

- Quem cochilava na mesa (ocioso há mais de 10 minutos) e levantava para uma roda, uma festa ou um passeio saía
  andando com o "zzz" na cabeça. Agora o "zzz" só aparece enquanto o personagem dorme.

## [0.3.0] - 2026-10-08

### Adicionado

- **Mod do Habblaud para o Claude Code** (2.1.287 ou mais novo): `npm run mod:install` instala, em cada conta, o
  marketplace desta pasta com o mod `habblaud` (uso de 5 horas e semanal ao vivo, uma linha no terminal quando outra
  sessão precisa de você e o comando `/habblaud`) e o plugin `habblaud-permissoes` (responder permissões pelo
  escritório; `-- --sem-permissoes` deixa de fora). `npm run mod:status` mostra o que cada conta tem e
  `npm run mod:uninstall` tira tudo. O `npm run docker:up` atualiza o mod de quem já instalou.

### Mudado

- O tap de statusline (`npm run usage:install`) e o hook de permissão (`npm run hooks:install`) viram o jeito antigo,
  para o Claude Code anterior ao 2.1.287. O `npm run mod:install` tira os dois da conta (com backup), porque o mod faz
  o mesmo. A interface e o README passam a ensinar o `npm run mod:install`.
- O script do hook de permissão mudou para `mod/habblaud-permissoes/hooks/permission-hook.mjs`. O caminho antigo
  (`scripts/permission-hook.mjs`) virou um atalho, então quem instalou o hook antes continua funcionando.
- Em Contas e uso, a origem dos números diz quando vêm do mod ("ao vivo (mod do Habblaud)").
- O leitor do uso ao vivo ignora um arquivo lido pela metade e fica com o último número bom, em vez de esconder a
  conta por um ciclo.

## [0.2.0] - 2026-10-08

Primeira versão publicada.

### Adicionado

- **Versão e atualizações:** a versão em uso aparece na barra superior e em Configurações › Sobre. A cada 6 horas o
  Habblaud confere as releases no GitHub; quando sai uma versão nova, aparece o selo **Nova versão**, com um aviso e o
  link do que mudou. `HABBLAUD_UPDATE_CHECK=0` desliga a consulta.
- **Meu dia** (tecla M): para onde foi o tempo dos agentes, quanto tempo esperaram você, tokens e custo, com 30 dias
  de histórico.
- **GitHub no escritório:** PR aberto ou mergeado e release publicada viram festa na sala; CI vermelho liga o alarme,
  até um CI verde.
- **Responder pelo escritório** (tecla P): com o hook instalado (`npm run hooks:install`), aprovar, recusar ou
  "sempre permitir" pedidos de permissão sem ir ao terminal. Só com acesso local.
- **Timelapse do dia** (tecla L): o escritório reproduz o dia em alta velocidade.
- **Terminal somente leitura** (tecla T): a conversa de cada agente, ao vivo, no estilo do Claude Code, com busca,
  filtro, botão de copiar e histórico das sessões dos últimos 7 dias. Só com acesso local.
- **Dia e noite** pela hora local e **sons** sintetizados no navegador (desligados por padrão).
- **Vida social:** quem está à toa se junta em rodas (TV, videogame, pingue-pongue, papo na copa, jokenpô valendo
  moedinhas), com personalidades, amizades e rivalidades.
- **Esperando o shell:** o agente que espera um comando longo fica na mesa com a ampulheta, e a espera vira uma gag.
- Forks de sessão aparecem no escritório.
- A página aberta se recarrega sozinha quando o servidor passa a servir outra versão.
- O container usa o fuso horário do computador.
- **O escritório:** cada projeto aberto no Claude Code vira uma sala e cada sessão, um personagem com nome próprio.
  Subagentes chegam, trabalham e entregam ao principal. Mostra as duas contas, com o uso de 5 horas e semanal de
  cada uma (tap de statusline), além de feed de atividade, avisos e modo demonstração. Roda no Node ou no Docker local.

[Não lançado]: https://github.com/marmottajr/habblaud/compare/v1.3.0...HEAD
[1.3.0]: https://github.com/marmottajr/habblaud/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/marmottajr/habblaud/compare/v1.1.2...v1.2.0
[1.1.2]: https://github.com/marmottajr/habblaud/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/marmottajr/habblaud/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/marmottajr/habblaud/compare/v1.0.13...v1.1.0
[1.0.13]: https://github.com/marmottajr/habblaud/compare/v1.0.12...v1.0.13
[1.0.12]: https://github.com/marmottajr/habblaud/compare/v1.0.11...v1.0.12
[1.0.11]: https://github.com/marmottajr/habblaud/compare/v1.0.10...v1.0.11
[1.0.10]: https://github.com/marmottajr/habblaud/compare/v1.0.9...v1.0.10
[1.0.9]: https://github.com/marmottajr/habblaud/compare/v1.0.8...v1.0.9
[1.0.8]: https://github.com/marmottajr/habblaud/compare/v1.0.7...v1.0.8
[1.0.7]: https://github.com/marmottajr/habblaud/compare/v1.0.6...v1.0.7
[1.0.6]: https://github.com/marmottajr/habblaud/compare/v1.0.5...v1.0.6
[1.0.5]: https://github.com/marmottajr/habblaud/compare/v1.0.4...v1.0.5
[1.0.4]: https://github.com/marmottajr/habblaud/compare/v1.0.3...v1.0.4
[1.0.3]: https://github.com/marmottajr/habblaud/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/marmottajr/habblaud/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/marmottajr/habblaud/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/marmottajr/habblaud/compare/v0.11.0...v1.0.0
[0.11.0]: https://github.com/marmottajr/habblaud/releases/tag/v0.11.0
[0.10.0]: https://github.com/marmottajr/habblaud/releases/tag/v0.10.0
[0.9.0]: https://github.com/marmottajr/habblaud/releases/tag/v0.9.0
[0.8.0]: https://github.com/marmottajr/habblaud/releases/tag/v0.8.0
[0.7.0]: https://github.com/marmottajr/habblaud/releases/tag/v0.7.0
[0.6.0]: https://github.com/marmottajr/habblaud/releases/tag/v0.6.0
[0.5.0]: https://github.com/marmottajr/habblaud/releases/tag/v0.5.0
[0.4.0]: https://github.com/marmottajr/habblaud/releases/tag/v0.4.0
[0.3.2]: https://github.com/marmottajr/habblaud/releases/tag/v0.3.2
[0.3.1]: https://github.com/marmottajr/habblaud/releases/tag/v0.3.1
[0.3.0]: https://github.com/marmottajr/habblaud/releases/tag/v0.3.0
[0.2.0]: https://github.com/marmottajr/habblaud/releases/tag/v0.2.0
