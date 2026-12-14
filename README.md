# plugin-trello

![Trello in Herdr](preview.png)

Trello inside the [Herdr](https://herdr.dev) desktop app, for you and for your agents:

- **The `trello` mod** (`mods/trello/`): the board as a native Herdr pane. It shows the lists as columns of cards, with labels, due dates, checklists, comments and members. Clicking a card opens its dialog, where you can:
  - move the card to another list;
  - rename the card and edit its description;
  - tick checklist items;
  - comment and archive;
  - **send the card to an open agent**.

  The board refreshes itself every minute and right after any change.
- **The `trello` CLI** (`bin/trello.js`): the same access from the command line, used by the agents in the terminals. It prints readable text, or `--json`.
- **The skill** (`skills/trello/SKILL.md`): teaches the agent to use the CLI.
- **A terminal pane** (`src/board-pane.js`, `herdr-plugin.toml`): the board for the herdr terminal app (herdrdev/herdr), which uses plugins instead of mods. See [The terminal pane](#the-terminal-pane-herdr-tui).

Requires Node 18 or newer. No dependencies.

## Installing

### From the gallery (the easy way)

At herdr.dev/mods, open the **trello** mod and ask Herdr's agent to add it, for example: *"add the mod https://github.com/Costenarojp/plugin-trello"*.

The agent:

1. copies `mods/trello/` into your mods and merges `keys.json` into your shortcuts;
2. tells you that the mod reaches the network (api.trello.com), runs programs (`curl`, the system's URL opener, `hc send`) and reads and writes `~/.config/herdr-trello/.env`;
3. walks you through connecting your Trello account, one step at a time (see below);
4. if you want, installs the `trello` CLI and the skill, so the agents in your terminals can use Trello too.

The script it follows is the "After adding it" section of `RECIPE.md`. It never asks for the API key or the token in the chat: you paste both into the mod's own dialog.

### Connecting your Trello account (step by step)

Trello only opens its API to a **Power-Up** key. Making one is free and takes a minute:

1. **Workspace:** a Power-Up needs a Trello Workspace. Almost every account already has one; if yours doesn't, create one at trello.com.
2. **Power-Up:** open https://trello.com/power-ups/admin, click **New** and fill in:
   - name: anything, for example `Herdr`;
   - Workspace: yours;
   - Iframe connector URL: leave it empty;
   - email, support contact and author: your own.

   Click **Create**. If you already have a Power-Up there, you can reuse it.
3. **API key:** in the Power-Up, open the **API key** tab and click **Generate a new API key**. Copy the **API key** (32 characters, 0-9 and a-f). The **Secret** shown next to it is not used: don't share it with anyone.
4. **Token:** open the board in Herdr (`Ctrl+Alt+Shift+T`) and click **Connect to Trello**:
   1. paste the API key into the first field;
   2. click **Generate token**: Trello opens the authorize page for "herdr Trello" (read and write, no expiry);
   3. click **Allow** and copy the token it shows;
   4. paste it into the second field and click **Connect**.

   From a terminal, `trello login` does the same.

Your boards show up. The credentials live in `~/.config/herdr-trello/.env` (`TRELLO_API_KEY`, `TRELLO_TOKEN`), a file of your own that both the mod and the CLI read. In the CLI, environment variables with these names take precedence.

To pick the board every new tab opens on, add `TRELLO_BOARD=<board name, shortLink or id>` to that file.

**The token gives read and write access to your Trello account: treat it like a password.** If it leaks (pasted in a chat, committed), revoke it in your Trello account settings, under applications, and connect again.

### The `trello` CLI and the skill, for agents in terminals

The gallery copies only the mod. The CLI and the skill live in this repository (Node 18 or newer, no dependencies):

```bash
git clone https://github.com/Costenarojp/plugin-trello
cd plugin-trello
npm link                 # puts the trello command on the PATH
trello config            # should show the key and the token as "set"
trello boards
```

Without `npm link`, add a shim to a folder that is already on the PATH:

```bat
:: trello.cmd
@echo off
node "C:\path\to\plugin-trello\bin\trello.js" %*
```

Skill for Claude Code: copy or link `skills/trello` to `~/.claude/skills/trello`. Other agents can read `skills/trello/SKILL.md` as their instructions.

### By hand, from a clone

Run it again after every change. Herdr only reloads files that really live in `mods/`, so a junction or symlink to the clone doesn't work:

```bash
npm run install-mod     # copies mods/trello to ~/.config/herdr-app/mods/trello
herdr-app check ~/.config/herdr-app/mods/trello
```

`RECIPE.md` describes the mod well enough to rebuild it from scratch.

## Usage

- Command palette (`Ctrl+Shift+P`): **Trello: open board in a tab** or **Trello: peek at board** (opens on top; the same command closes it).
- Shortcuts (in Herdr's `keys.json`): `Ctrl+Alt+T` opens the board in a new tab, `Ctrl+Alt+Shift+T` shows or hides the board on top of everything.
- On the board: click the board name to switch boards (each tab keeps its own; every new tab opens on `TRELLO_BOARD`). The filter searches by name, label or member, `‹ ›` moves a card to the next list and `+ Add a card` creates a card.
- In the card dialog: screenshots show as thumbnails (click to see them large or open them in the viewer); click the title or the description to edit them, click a list to move the card there, and click checklist items to tick them. **Send to agent** types into the chosen agent's terminal a request to read the card with `trello card <id>`.

CLI:

```bash
trello login
trello board [B]             # the interactive board in this terminal (see "The terminal pane")
trello boards
trello cards [--board B] [--list L]
trello card <card>
trello attachments <card>    # downloads its images (screenshots) and prints their paths
trello search "text"
trello comment <card> "text"                 # or --file notes.md (- reads stdin)
trello edit-comment <card> last "new text"   # your newest comment, or the id `trello card` shows
trello delete-comment <card> <id>            # your own comments only
trello move <card> "Done"
trello create "To Do" "Title" --desc "Details"
trello edit <card> --name "New title" --desc "New description"   # or --desc-file notes.md (- reads stdin)
trello checklist <card> "Steps" --item "Reproduce" --item "Fix"
trello add-item <card> "Write a test" [--checklist "Steps"]
trello check <card> "reproduce"              # and uncheck
trello labels                                # the board's labels
trello label <card> "bug"                    # and unlabel; --color red creates a missing label
trello due <card> 2026-12-20                 # or "2026-12-20 18:00", none; --done / --undone
trello complete <card>                       # marks the card complete (no due date needed); incomplete undoes it
trello members                               # the board's members
trello assign <card> me                      # and unassign; username, full name or me
trello attach <card> screenshot.png build.log   # uploads files; a URL becomes a link; --name names it
```

`<card>` is the shortLink (8 characters), the id or the URL. `B` is the board's id, shortLink, URL or name. Lists, checklist items, labels and members can be given by name (or part of it) or id; when a name matches more than one, the command lists the candidates.

## The terminal pane (herdr TUI)

For the herdr terminal app ([herdrdev/herdr](https://github.com/herdrdev/herdr)), the board is a plugin pane drawn in the terminal:

- every list is a column, and each card is a two-line tile: its labels as colored dots and its name, then its badges (due date, in red when overdue and green when done, checklist progress, comments, attachments, description) and its members' initials;
- Enter opens the card: labels, due date, members, the description, checklists with a progress bar, attachments and comments;
- from the board or the card you can move, rename, comment, mark complete, archive and **send the card to an agent** (it picks one from `herdr agent list` and prompts it to read the card with `trello card`);
- in the card you also edit the description in your editor (`$VISUAL`, `$EDITOR`, else Notepad on Windows and nano or vi elsewhere), tick and add checklist items, add and remove labels and members, set the due date and open attachments (images are downloaded first, as `trello attachments` does);
- the board reloads every minute, and without credentials it walks you through connecting your account, like the mod.

Outside herdr, `trello board [board]` opens the same pane in any terminal (PowerShell, Windows Terminal, a Herdr desktop tab): only **send to an agent** needs herdr.

Install it:

```bash
herdr plugin install Costenarojp/plugin-trello      # or, from a clone: herdr plugin link <path to the clone>
```

Open it with `herdr plugin pane open --plugin trello --entrypoint board`, or bind a key to it in herdr's `config.toml` (`~/.config/herdr/config.toml`, `%APPDATA%\herdr\config.toml` on Windows) and run `herdr server reload-config`:

```toml
[[keys.command]]
key = "prefix+t"
type = "plugin_action"
command = "trello.open-board"
description = "Trello board"
```

Keys (`?` or F1 shows them in the pane):

| Board | | Card | |
|---|---|---|---|
| `←→↑↓` / `hjkl` | pick a list and a card | `↑↓` `PgUp` `PgDn` | scroll |
| `Enter` | open the card | `d` | edit the description |
| `<` `>` | move to the next list | `t` / `+` | tick / add a checklist item |
| `m` | move to a list… | `l` / `u` | labels / members |
| `n` | new card | `D` | due date |
| `c` / `e` | comment / rename | `f` | open an attachment |
| `x` | mark complete | `c` `e` `m` `x` `s` `a` | as on the board |
| `s` | send to an agent | `o` | open in the browser |
| `a` | archive | `r` | reload |
| `/` | filter (`Esc` clears) | `Esc` | back to the board |
| `b` / `r` / `o` | boards / reload / browser | | |
| `L` / `q` | connect an account / quit | | |

The pane is tested in a real terminal, also through `trello board` (navigation, the card view, the filter, the board picker, the help), but not yet inside herdr itself.
