# Trello

A Trello board inside Herdr: the lists of a board as columns of cards you can work on without leaving the window. You can move cards, rename them, edit descriptions, tick checklist items, comment, archive cards and look at their screenshots. A card can also be handed to a coding agent running in one of your terminals with one click.

![Trello](preview.png)

## What you see

**The board** (a tab, a pane, or the `mod.open` overlay at 92% × 88% of the window):

- **Header bar** (46 px, `chrome` background, `border` line below it), left to right:
  - the board name in 14 px semibold with a `▾`; clicking it opens the board picker;
  - a 260 px filter field ("Filter: name, label, member");
  - a braille spinner (`⠋⠙⠹…`, 90 ms per frame) only while loading;
  - an error in `blocked` color, if any;
  - the buttons **Refresh**, **Open in Trello** (the board in the browser) and **Account** (the login dialog).
- **Columns**: one per open Trello list, 272 px wide with 10 px gaps, on the `canvas` background. Each column is full height, rounded 10, on `surface` with a `border` outline.
  - Its header is the list name (13 px semibold, truncated), with the card count on the right in `dim`.
  - Its cards scroll vertically inside the column.
  - "+ Add a card" sits at the bottom of the column.
  - The row of columns scrolls sideways when the columns don't fit.
- **Card tiles**: padding 8, rounded 8, `background` color, `border` outline turning `accent` on hover. Top to bottom:
  - the labels as small chips in Trello's colors, with dark text (an unnamed label is a 32×6 px bar);
  - the card name, 12.8 px, wrapping;
  - a badge line in `dim` (11.5 px):
    - `◷ Dec 10` due date (with the year when it isn't this one): `blocked` when overdue, `done` when complete;
    - `☑ n/m` checklist progress, in `done` when all items are checked;
    - `✎ n` comment count;
    - `≡` when the card has a description;
    - `‹` / `›` buttons on the right, to move the card to the previous or next list;
  - a right-aligned row of 20 px round member avatars with their initials.

**The card dialog** (760 px × 86%, scrolls as a whole):

- **Title and position:** the title (17 px semibold) with a `✕` close button, then "in list <list> · <shortLink>" in `dim`.
- **LIST:** every list of the board as a pill (26 px, rounded 13). The current list is filled with `accent`, and clicking another one moves the card there.
- **DETAILS:** label chips, the due date and `@username` of each member.
- **DESCRIPTION:** the description rendered as Markdown on `surface`. Clicking it turns it into a textarea with Save / Cancel.
- **Checklists:** one section per checklist, with "name (done/total)" as its heading. Each item is a row with `☑` (in `done` color, text `dim`) or `☐`, and clicking the row toggles it.
- **ATTACHMENTS:**
  - uploaded images as 198×124 thumbnails, with their names below; while they download, the thumbnail reads "Downloading…";
  - clicking a thumbnail opens it large in its own dialog, with "Open in viewer" (the system image viewer);
  - other files and links are `↗ name` rows that open with the system's default app or the browser.
- **COMMENTS (n):**
  - a textarea and the **Comment** button;
  - then every comment: author in semibold, date in `dim`, and the text as Markdown on `surface`.
- **Actions:**
  - **Send to agent** (primary) toggles a list of the open agents (app, space · tab);
  - **Open in Trello**;
  - **Archive** on the right in `blocked` color, which asks again as "Confirm archive".

**Other dialogs:**
- The board picker is a 320 px popup listing your open boards, with the current one on `selected`.
- "New card in …" (440 px) has a name field with Cancel / Create.
- "Connect to Trello" (520 px):
  1. the first step asks for the API key, with a button to open trello.com/power-ups/admin;
  2. the second step asks for the token (masked), with **Generate token**, which opens Trello's authorize page;
  3. a note names the file the credentials are saved to.

## How it behaves

- **Opening:** a board opens on the default board (`TRELLO_BOARD` in the credentials file), else on the first board of the account. `props.board` (an id or shortLink) opens a given board.
- **Switching boards:** each board copy keeps its own board. The picker answers only the copy that opened it.
- **Refreshing:** the board reloads every 60 s while the window is visible. Every copy also reloads within half a second after any change made from any copy.
- **Filter:** it narrows every column at once, by card name, label name, member name or username.
- **Card actions:** every action (move, rename, description, checklist, comment, create, archive) writes to Trello, then reloads. Success and errors show as Herdr notifications titled "Trello".
- **Send to agent:** it types into the chosen agent's terminal (`hc send`, which presses Enter), then focuses that agent. The text is: `Look at the Trello card "<name>" (<url>). Read it with: trello card <shortLink>.` When the card has images, it adds: `Its images (screenshots): trello attachments <shortLink> (downloads them and prints their paths).`
- **Without credentials:** the board shows "Connect your Trello account to see your boards." with a **Connect to Trello** button.
- **Keys** (`keys.json`): `ctrl-alt-t` opens a new Trello tab and `ctrl-alt-shift-t` toggles the overlay. Key commands for the shown board are `trello.next-board` and `trello.reload`.
- **Palette:** it offers "Trello: open board in a tab" and "Trello: peek at board".

## Built from

- **Files:** `mods/trello/main.js` is one `View` with roles chosen by `props.role`: `board` (default), `card`, `boards`, `new`, `login`, `image`. `mods/trello/api.js` holds the Trello REST client, the credentials and the label colors.
- **`mod.json`:**
  - `place: "none"`;
  - an overlay `{kind: "dialog", width: 0.92, height: 0.88}`;
  - two palette entries: `tab.new {mod: "trello", name: "Trello"}` and `mod.open {name: "trello"}`.
- **Trello REST API** (`https://api.trello.com/1`, key + token as query parameters):
  - **Read:** `members/me` and `members/me/boards`; `boards/{id}`, its `lists` and its `cards`, the cards with `badges` and members; `cards/{id}` with the list, members, checklists, `commentCard` actions and attachments (`name,url,mimeType,isUpload`).
  - **Write:**
    - `PUT cards/{id}` with `idList`, `name`, `desc` or `closed`;
    - `POST cards/{id}/actions/comments`;
    - `POST cards`;
    - `PUT cards/{id}/checkItem/{id}` with `state`.
- **Credentials:** `~/.config/herdr-trello/.env` (`TRELLO_API_KEY`, `TRELLO_TOKEN`, optional `TRELLO_BOARD`), read with `readTextFile` and written with `writeTextFile`. The `trello` CLI in this repository reads the same file.
- **Attachments:** uploaded attachments only download with an `Authorization: OAuth oauth_consumer_key="…", oauth_token="…"` header. `fetch` gives text only, so the mod runs `curl -sSL --fail --create-dirs -o <file> -H <auth> <url>` and keeps files in `data/trello/att/<card shortLink>/<attachment id>.<ext>` under the app home. `image()` reads paths relative to the app home, and that folder is outside `mods/`, so writing there doesn't reload the mod.
- **Opening URLs and files:** `exec` with `rundll32 url.dll,FileProtocolHandler <url-or-path>` on Windows, `open` on macOS, `xdg-open` elsewhere.
- **Shared state:**
  - `trello.pick` (`{target, board, n}`): the picker answering the copy whose random `copyId` it was given;
  - `trello.rev`: a counter bumped after each change.
  - Board copies check both every 500 ms with `cx.timer.every`, never from `render`.
- **Loads:** each load gets a sequence number, and only the latest load's result is applied.
- **Herdr functions:** `openOverlay`, `closeOverlay`, `notify`, `agents`, `hc`, `run("agent.focus")`, `nextCommand`, `window()?.visible`, `theme()`.
- **Widgets:** `InputState`/`Input`, `TextareaState`/`Textarea`, `TextView.markdown`, `image`, and `.frames` for the spinner.
- **Label colors:** green `#4bce97`, yellow `#e2b203`, orange `#faa53d`, red `#f87462`, purple `#9f8fef`, blue `#579dff`, sky `#6cc3e0`, lime `#94c748`, pink `#e774bb`, black `#8590a2`. The `_light`/`_dark` variants use the base color.

**This mod reaches the network** (api.trello.com and trello.com), **runs programs** (`curl`, the system URL opener, `hc send`) and **reads and writes a file outside its folder** (`~/.config/herdr-trello/.env`).

## Watch out

- **Scrolling sideways:** the column row must sit in a bounded scroll area: `div().flex_1().min_h(0).w_full().min_w(0).overflow_x_scrollbar()` around an `h_flex().h_full()`. Otherwise the row grows to fit every column and never scrolls. Columns are `h_full()`, so their card lists (`flex_1().min_h(0).overflow_y_scrollbar()`) scroll.
- **Board switching:** don't keep a single shared "current board" for all copies. A second tab opening on the default board will undo a switch in the first.
- **No `cx.spawn` from `render`:** watch shared state from a timer.
- **Text inputs:** `InputState`/`TextareaState` are created in `init` and never in `render`.
- **Installing:** Herdr hot-reloads files that really live in `mods/`. A junction or symlink to a git checkout is not watched, so copy the folder (`scripts/install-mod.mjs`).
- **Attachment URLs:** they answer 401 in a browser, so always download with the header.
- **`hc send` presses Enter:** the text goes in as the agent's next prompt.
- **The `trello` CLI:** the agent prompt assumes it is on the agent's PATH (`bin/trello.js`). Without it, the agent still gets the card URL. Installing it is step 6 of the setup below.
- **Credentials:** nothing works before the setup below. Its keys come from a Trello Power-Up, which most people have never made.
- **Limits:** 50 comments are shown per card. Archived lists and cards are not shown.

## Done when

- **Login:** with no credentials file, the board shows the connect button. Entering a valid key and token creates `~/.config/herdr-trello/.env` and loads the boards.
- **Board:** a board with more lists than fit scrolls sideways, and a long list scrolls inside its column.
- **Switching:** picking another board in the header switches that tab only, and a new tab still opens on `TRELLO_BOARD`.
- **Moving:** `›` on a card moves it to the next list in Trello, and the board updates in under a second.
- **Card edits:** in the card dialog, toggling a checklist item, adding a comment and editing the description all show up on trello.com.
- **Images:** a card with uploaded screenshots shows their thumbnails, and clicking one opens it large.
- **Agents:** Send to agent → an agent types the card prompt into that agent's terminal and focuses it.
- **Check:** `herdr-app check mods/trello` passes.

## After adding it: walk the person through the setup

The mod shows nothing until it is connected to a Trello account, and a
first-time user does not know where the keys come from. After copying
the mod and merging `keys.json`, guide the person through the steps
below. Go one step at a time, in their language, and wait for them to
finish each step before you give the next one.

**Never ask for the API key or the token in the chat, and never type
them yourself.** The person pastes them into the mod's "Connect to
Trello" dialog, which checks them and saves them to
`~/.config/herdr-trello/.env`. If they paste the token in the chat
anyway, tell them to revoke it (Trello account settings →
Applications/Power-Ups, "herdr Trello") and generate a new one.

1. **Node 18+** (only for the optional `trello` CLI, step 6): check `node --version`.
2. **A Trello Workspace.** The API key belongs to a Power-Up, and a Power-Up
   needs a Workspace. Most accounts already have one. If theirs has none,
   they create one on trello.com ("Create" → "Create Workspace").
3. **Create a Power-Up.** At https://trello.com/power-ups/admin (signed in),
   they click **New** and fill in the form:
   - name: anything, e.g. `Herdr`;
   - Workspace: theirs;
   - Iframe connector URL: leave it empty;
   - email, support contact and author: their own.
   Then **Create**. If a Power-Up already exists there, they can reuse it.
4. **Generate the API key.** In the Power-Up, they open the **API key** tab
   and click **Generate a new API key**. They need only the **API key**
   (32 characters, 0-9 and a-f). The **Secret** on the same page is not
   used: tell them to keep it private and not to send it anywhere.
5. **Connect the board.** Open the board with `herdr-app do mod.open --name trello`
   (or `ctrl-alt-shift-t`). It shows **Connect to Trello**, and then they:
   1. paste the API key in the first field;
   2. click **Generate token**, which opens Trello's authorize page for
      "herdr Trello" (read and write, no expiry);
   3. click **Allow** and copy the token Trello shows;
   4. paste the token in the second field and click **Connect**.
   The boards load. To pick the board every new tab opens on, ask which
   board they want and add `TRELLO_BOARD=<board name, shortLink or id>`
   to `~/.config/herdr-trello/.env`. It is not a secret, so you can write it.
6. **Optional: Trello for the agents in the terminals.** Ask if they want
   it. The gallery copy holds only the mod, and the `trello` CLI and its
   skill live in this repo:
   ```bash
   git clone https://github.com/Costenarojp/plugin-trello
   cd plugin-trello && npm link          # puts `trello` on the PATH
   ```
   If `npm link` is not an option, add a `trello` shim to a folder on the
   PATH that runs `node <clone>/bin/trello.js` with the arguments. For
   Claude Code, copy `skills/trello` to `~/.claude/skills/trello`. Other
   agents read `skills/trello/SKILL.md` as their instructions. The CLI
   reads the same `.env`, so it needs no new login. Check it with
   `trello config` (key and token "set") and `trello boards`.

Done when the board lists their boards, and, if they set up step 6,
`trello boards` in a terminal lists them too.
