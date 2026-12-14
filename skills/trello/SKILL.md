---
name: trello
description: Read and update the team's Trello boards (boards, lists/columns, cards, comments, checklists, labels, due dates, members, attachments) with the `trello` CLI. Use when the user mentions Trello, the board ("quadro"), a column or list ("coluna", "lista"), a card ("cartão"), or asks what to work on next.
---

# Trello

The `trello` CLI (from the herdr Trello plugin) talks to Trello with the
user's credentials. Every command prints readable text; add `--json` for
the raw data.

`trello board` is the interactive board for the user's own terminal: don't
run it (it needs a TTY and refuses without one). If the user asks how to
see the board, tell them to run `trello board` themselves.

## Read

```bash
trello boards                          # boards you can see
trello cards                           # open cards of the default board, by list
trello cards --list "Doing"            # one list only
trello cards --board "Other board"     # another board (id, shortLink, URL or name)
trello card <card>                     # description, checklists, comments
trello attachments <card>              # download its images (prints) and print their paths
trello search "login bug"              # Trello search syntax
```

A "column" (coluna) on the board is a Trello list: `trello cards --list "<part of its name>"`.
The default board comes from TRELLO_BOARD (set by `trello login` or the .env); pass `--board` for others.

`<card>` is the card's shortLink (the 8-char code printed by `cards`), id
or URL.

## Write (only when the user asked for it)

```bash
trello comment <card> "Fixed in abc1234, ready for review"   # or --file F (- reads stdin)
trello edit-comment <card> last "New text"       # your newest comment, or its id from `trello card`
trello delete-comment <card> <comment-id>        # only your own comments can be changed
trello move <card> "Done"
trello create "To Do" "Card title" --desc "Details"

trello edit <card> --name "New title"            # rename
trello edit <card> --desc "New description"      # replaces the whole description
trello edit <card> --desc-file notes.md          # long/multi-line text (- reads stdin)

trello checklist <card> "Steps" --item "Reproduce" --item "Fix"   # reuses a checklist with that name
trello add-item <card> "Write test" [--checklist "Steps"]
trello check <card> "reproduce"                  # item name, part of it, or id
trello uncheck <card> "reproduce"

trello labels                                    # the board's labels
trello label <card> "bug"                        # name or color; --color red creates a missing one
trello unlabel <card> "bug"

trello due <card> 2026-12-20                     # or "2026-12-20 18:00", or none
trello due <card> --done                         # or --undone
trello complete <card>                           # mark the card complete (no due date needed); incomplete undoes it

trello members                                   # the board's members
trello assign <card> me                          # username, full name or me
trello unassign <card> me

trello attach <card> result.png build.log        # uploads files
trello attach <card> https://github.com/o/r/pull/1 --name "PR"   # attaches a link
```

`edit --desc` replaces the description: to add to it, read it with
`trello card <card> --json`, change the text and send it whole.
When a name matches more than one item, label or member, the command
fails and lists the candidates with their ids: retry with more of the
name or the id.

## Workflow

1. When given a card, read it with `trello card <card>` before starting:
   the description, checklists and comments are the spec.
   If it has image attachments (screenshots, mockups of screens), run
   `trello attachments <card>` and open the printed image files: they are
   often the real spec. Attachment URLs need auth, so never fetch them directly.
2. Do not change cards (move, comment, edit or delete comments, create,
   edit, check items, labels, due dates, members, attachments) unless the
   user asked you to.
3. If a command fails with "credentials not found", the user has not
   connected Trello yet. Walk them through it one step at a time:
   1. At https://trello.com/power-ups/admin, open their Power-Up, or create
      one: "New", any name (e.g. Herdr), their Workspace, iframe URL left
      empty, "Create".
   2. In its "API key" tab, "Generate a new API key". Only the API key is
      used; the secret stays private.
   3. Run `trello login` in their own terminal (or click Account on the
      Trello board in Herdr). It asks for the key, opens Trello's
      authorize page ("Allow") and asks for the token.
   Never ask for the API key or token in the chat, and never put them in
   a command yourself. If they paste the token in the chat anyway, tell
   them to revoke it in their Trello account settings and log in again.
