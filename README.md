# plugin-trello

![Trello no Herdr](preview.png)

Trello dentro do [Herdr](https://herdr.dev) desktop, para você e para os agentes:

- **Mod `trello`** (`mods/trello/`): o quadro como painel nativo do Herdr. Mostra as listas como colunas de cartões, com etiquetas, prazo, checklist, comentários e membros. Clicar num cartão abre a janela dele, onde dá para:
  - mover o cartão de lista;
  - renomear o cartão e editar a descrição;
  - marcar itens de checklist;
  - comentar e arquivar;
  - **enviar o cartão para um agente** aberto (a interface do mod é em inglês).

  O quadro se atualiza sozinho a cada minuto e logo depois de qualquer mudança.
- **CLI `trello`** (`bin/trello.js`): o mesmo acesso pela linha de comando, usado pelos agentes nos terminais. A saída é texto legível ou `--json`.
- **Skill `skills/trello/SKILL.md`**: ensina o agente a usar a CLI.
- **Painel de terminal** (`src/board-pane.js`, `herdr-plugin.toml`): versão para o herdr TUI (herdrdev/herdr), que usa plugins em vez de mods.

Requer Node 18 ou mais novo. Não tem dependências.

## Credenciais

Ficam em `~/.config/herdr-trello/.env` (`TRELLO_API_KEY`, `TRELLO_TOKEN`, opcional `TRELLO_BOARD`), e o mod e a CLI leem o mesmo arquivo. Variáveis de ambiente com esses nomes têm prioridade na CLI.

Para criar o arquivo, use o botão **Account** do quadro ou `trello login`. Os dois pedem a **API key** (em https://trello.com/power-ups/admin, aba "API key" de um Power-Up; o "segredo" não é usado), abrem o navegador para autorizar e pedem o **token**.

## Instalação

Pela galeria (herdr.dev/mods): peça ao agente do Herdr para adicionar o mod deste repositório. Ele copia `mods/trello/` e junta o `keys.json` aos seus atalhos. O `RECIPE.md` descreve o mod para reconstruí-lo do zero.

À mão, a partir de um clone (rode de novo depois de cada mudança; o Herdr só recarrega arquivos que estão de fato em `mods/`, então uma junção ou symlink para o clone não funciona):

```bash
npm run install-mod     # copia mods/trello para ~/.config/herdr-app/mods/trello
herdr-app check ~/.config/herdr-app/mods/trello
```

CLI `trello` para os agentes: ponha `bin/trello.js` no PATH, por exemplo com `npm link`, ou com um atalho numa pasta que já esteja no PATH:

```bat
:: trello.cmd
@echo off
node "C:\caminho\para\plugin-trello\bin\trello.js" %*
```

Skill para o Claude Code: copie ou ligue `skills/trello` em `~/.claude/skills/trello`.

## Uso

- Paleta de comandos (`Ctrl+Shift+P`): **Trello: open board in a tab** ou **Trello: peek at board** (abre por cima e fecha de novo com o mesmo comando).
- Atalhos (no `keys.json` do Herdr): `Ctrl+Alt+T` abre o quadro numa aba nova, `Ctrl+Alt+Shift+T` mostra ou esconde o quadro por cima de tudo.
- No quadro: clique no nome do quadro para trocar de quadro (cada aba guarda o seu; toda aba nova abre no `TRELLO_BOARD`). O filtro procura por nome, etiqueta ou membro, `‹ ›` move o cartão para a lista ao lado e `+ Add a card` cria um cartão.
- Na janela do cartão: os prints aparecem como miniaturas (clique para ver grande ou abrir no visualizador); clique no título ou na descrição para editar, clique numa lista para mover o cartão, e clique nos itens da checklist para marcar. **Send to agent** escreve no terminal do agente escolhido um pedido para ler o cartão com `trello card <id>`.

CLI:

```bash
trello login
trello boards
trello cards [--board B] [--list L]
trello card <card>
trello attachments <card>    # baixa as imagens (prints) e mostra os caminhos
trello search "texto"
trello comment <card> "texto"                # ou --file arquivo.md (- lê o stdin)
trello edit-comment <card> last "novo texto" # seu último comentário, ou o id que o `trello card` mostra
trello delete-comment <card> <id>            # só os seus comentários
trello move <card> "Done"
trello create "To Do" "Título" --desc "Detalhes"
trello edit <card> --name "Novo título" --desc "Nova descrição"   # ou --desc-file arquivo.md (- lê o stdin)
trello checklist <card> "Passos" --item "Reproduzir" --item "Corrigir"
trello add-item <card> "Escrever teste" [--checklist "Passos"]
trello check <card> "reproduzir"             # e uncheck
trello labels                                # etiquetas do quadro
trello label <card> "bug"                    # e unlabel; --color red cria a etiqueta que não existe
trello due <card> 2026-12-20                 # ou "2026-12-20 18:00", none; --done / --undone
trello complete <card>                       # marca o cartão como completo (mesmo sem prazo); incomplete desfaz
trello members                               # membros do quadro
trello assign <card> me                      # e unassign; username, nome ou me
trello attach <card> print.png build.log     # envia arquivos; uma URL vira link; --name dá o nome
```

`<card>` é o shortLink (8 caracteres), o id ou a URL. `B` é o id, shortLink, URL ou nome do quadro. Listas, itens de checklist, etiquetas e membros podem ser o nome (ou parte dele) ou o id; se o nome bater com mais de um, o comando lista os candidatos.
