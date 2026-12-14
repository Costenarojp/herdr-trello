// Trello for Herdr: the board as columns of cards, and the card itself, editable.
//
// One mod, several roles (props.role):
//   board (default)  the board: a tab (palette "Trello: abrir quadro"), a pane, or the
//                    mod.open dialog. Board picker, filter, ‹ › to move a card, + to add one.
//   card             dialog for one card: move, rename, description, checklists, comments,
//                    archive, open in Trello, send it to an agent.
//   boards           popup: pick the board of the copy that opened it (props.target).
//   new              dialog: a new card's name.
//   login            dialog: API key + token, saved to ~/.config/herdr-trello/.env
//                    (the same file the `trello` CLI the agents use reads).
//
// Each board copy keeps its own board (default TRELLO_BOARD). Copies talk through shared
// state: "trello.pick" ({target, board, n}: the picker answering its copy) and "trello.rev"
// (bumped after every change, so every board copy reloads).
import { View, div, image } from "gpui-kit";
import * as fs from "fs/promises";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, TextView } from "gpui-base";
import {
  appHome, theme, props, run, closeOverlay, openOverlay, shared, setShared, checking, exec, hc, agents, notify, window, nextCommand,
} from "herdr";
import { Trello, loadConfig, saveConfig, isApiKey, authorizeUrl, labelColor, configPath, isImage } from "./api.js";

const MOD = "trello";
const REFRESH_MS = 60_000;
const COLUMN = 272;

const bumpRev = () => setShared("trello.rev", (shared("trello.rev") ?? 0) + 1);

// Where downloaded attachments go: under the app's folder (image() reads from there), outside mods/.
const ATT_DIR = "data/trello/att";
const absPath = (rel) => `${appHome().replace(/\\/g, "/")}/${rel}`;
function attachmentPath(card, att) {
  const ext = (/\.([A-Za-z0-9]{1,5})$/.exec(att.name ?? "") ?? [])[1] ?? "bin";
  return `${ATT_DIR}/${card.shortLink}/${att.id.slice(-10)}.${ext.toLowerCase()}`;
}
async function exists(path) {
  try { await fs.stat(path); return true; } catch { return false; }
}

function openUrl(url) {
  if (!url) return;
  if (/^[A-Za-z]:\//.test(url)) url = url.replace(/\//g, "\\"); // a local file
  const platform = globalThis.process?.platform;
  if (platform === "win32") exec("rundll32", ["url.dll,FileProtocolHandler", url]);
  else if (platform === "darwin") exec("open", [url]);
  else exec("xdg-open", [url]);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "Dec 10", with the year when it isn't this year.
function dueText(card) {
  if (!card.due) return null;
  const d = new Date(card.due);
  const year = d.getFullYear() === new Date().getFullYear() ? "" : `, ${d.getFullYear()}`;
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${year}`;
}

// "Dec 10, 2026 14:05" in local time.
function dateTime(iso) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function dueColor(card, t) {
  if (!card.due) return t.dim;
  if (card.dueComplete) return t.done;
  return new Date(card.due) < new Date() ? t.blocked : t.muted;
}

// Small styled controls.
function button(id, text, action, { primary = false, danger = false } = {}) {
  const t = theme();
  const bg = primary ? t.solid : t.raised;
  const fg = primary ? t.solid_foreground : danger ? t.blocked : t.foreground;
  return h_flex().id(id).h(30).px(12).items_center().rounded(7).flex_none()
    .border_1().border_color(primary ? t.solid : t.input).bg(bg).text_color(fg).text_size(12.5)
    .cursor_pointer().hover((s) => s.opacity(0.85))
    .on_click((e, cx) => { cx.stop_propagation(); action(e, cx); })
    .child(text);
}

function chip(text, color, fg) {
  return div().px(6).py(1).rounded(4).bg(color).text_color(fg ?? "#1d2125").text_size(11).font_semibold().child(text);
}

export default class TrelloView extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.role = p.role ?? "board";
    this.overlay = p.overlay ?? null;
    this.error = null;
    this.loading = true;
    this.client = null;
    this.config = null;

    if (this.role === "board") {
      this.lists = [];
      this.board = null;
      this.wantBoard = p.board ?? null; // this copy's board (props.board: id or shortLink); null: TRELLO_BOARD
      this.copyId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      this.seenRev = shared("trello.rev") ?? 0;
      this.seenPick = shared("trello.pick")?.n ?? 0;
      this.filter = "";
      this.filterInput = InputState.new({ placeholder: "Filter: name, label, member" });
      this.filterInput.on("change", (_e, cx) => { this.filter = this.filterInput.value().trim().toLowerCase(); cx.notify(); });
      if (checking()) return;
      cx.spawn((cx) => this.loadBoard(cx));
      cx.timer.every(REFRESH_MS, (cx) => {
        if (window()?.visible !== false && !this.loading) cx.spawn((cx) => this.loadBoard(cx, { quiet: true }));
      });
      // Another copy picked a board or changed a card: cheap check, no network unless it changed.
      cx.timer.every(500, (cx) => this.watchShared(cx));
      // Key commands: "trello.next-board", "trello.reload".
      cx.spawn(async (cx) => {
        for (;;) {
          const command = await nextCommand();
          if (command === "reload") cx.spawn((cx) => this.loadBoard(cx, { quiet: true }));
          if (command === "next-board") cx.spawn((cx) => this.nextBoard(cx));
        }
      });
    } else if (this.role === "card") {
      this.card = null;
      this.lists = [];
      this.editing = null;         // "name" | "desc" | null
      this.confirmArchive = false;
      this.picking = false;        // agent list shown
      this.nameInput = InputState.new({});
      this.nameInput.on("submit", (_e, cx) => this.rename(cx));
      this.descInput = TextareaState.new({ rows: 8 });
      this.files = {};             // attachment id -> "loading" | relative path | "error"
      this.commentInput = TextareaState.new({ placeholder: "Write a comment…", rows: 3 });
      this.handle = cx.focus_handle();
      this.handle.focus();
      if (checking()) return;
      cx.spawn((cx) => this.loadCard(cx));
    } else if (this.role === "image") {
      this.loading = false;
    } else if (this.role === "boards") {
      this.boards = [];
      if (checking()) return;
      cx.spawn(async (cx) => {
        await this.withClient(cx, async (t) => { this.boards = await t.boards(); });
        cx.notify();
      });
    } else if (this.role === "new") {
      this.nameInput = InputState.new({ placeholder: "Card name" });
      this.nameInput.on("submit", (_e, cx) => this.createCard(cx));
      this.nameInput.focus();
      cx.timer.after(300, () => this.nameInput.focus());
      this.loading = false;
    } else if (this.role === "login") {
      this.keyInput = InputState.new({ placeholder: "API key (32 characters)" });
      this.tokenInput = InputState.new({ placeholder: "Token" });
      this.tokenInput.set_masked(true);
      this.tokenInput.on("submit", (_e, cx) => this.login(cx));
      this.loading = false;
      if (checking()) return;
      cx.spawn(async (cx) => {
        const c = await loadConfig();
        if (c.apiKey) this.keyInput.set_value(c.apiKey);
        (c.apiKey ? this.tokenInput : this.keyInput).focus();
        cx.notify();
      });
    }
  }

  // ------------------------------------------------------------ data

  async withClient(cx, task) {
    try {
      if (!this.client) {
        this.config = await loadConfig();
        if (!this.config.apiKey || !this.config.token) {
          this.client = null;
          this.error = "login";
          this.loading = false;
          return;
        }
        this.client = new Trello(this.config);
      }
      await task(this.client);
      this.error = null;
    } catch (e) {
      this.error = String(e?.message ?? e);
    }
    this.loading = false;
  }

  // Loads this copy's board: the one picked in its header, else the default (TRELLO_BOARD),
  // else the first one. Every load gets a number and only the latest one's result is kept,
  // so a slow load never undoes a later switch.
  async loadBoard(cx, { quiet = false } = {}) {
    const seq = (this.seq = (this.seq ?? 0) + 1);
    if (!quiet) { this.loading = true; this.client = null; cx.notify(); } // a full load rereads the credentials
    let result = null;
    await this.withClient(cx, async (t) => {
      const ref = this.wantBoard ?? this.config.board;
      const board = ref ? await t.board(ref) : (await t.boards())[0];
      if (!board) throw new Error("No boards in this account.");
      const [lists, cards] = await Promise.all([t.lists(board.id), t.cards(board.id)]);
      result = { board, lists, cards };
    });
    if (seq !== this.seq) return; // a newer load is on its way
    this.loading = false;
    if (result) {
      const { board, lists, cards } = result;
      this.board = board;
      this.wantBoard = board.id;
      this.lists = lists.map((l) => ({
        ...l,
        cards: cards.filter((c) => c.idList === l.id).sort((a, b) => a.pos - b.pos),
      }));
    }
    cx.notify();
  }

  async loadCard(cx) {
    await this.withClient(cx, async (t) => {
      this.card = await t.card(props().card);
      this.lists = await t.lists(this.card.idBoard);
    });
    cx.notify();
    if (this.card) cx.spawn((cx) => this.fetchImages(cx));
  }

  // Downloads the card's uploaded images (once; kept in data/trello/att) to show them here.
  async fetchImages(cx) {
    const c = this.card;
    for (const a of c.attachments ?? []) {
      if (!a.isUpload || !isImage(a) || this.files[a.id]) continue;
      this.files[a.id] = "loading";
      cx.notify();
      this.files[a.id] = await this.fetchFile(a);
      cx.notify();
    }
  }

  async fetchFile(a) {
    const rel = attachmentPath(this.card, a);
    try {
      if (!(await exists(absPath(rel)))) await this.client.download(a.url, absPath(rel));
      return rel;
    } catch (e) {
      notify({ title: "Trello", body: String(e?.message ?? e), level: "error" });
      return "error";
    }
  }

  // An attachment that isn't a shown image: links open in the browser, files download and open.
  openAttachment(a, cx) {
    if (!a.isUpload) return openUrl(a.url);
    cx.spawn(async () => {
      const rel = this.files[a.id] && this.files[a.id] !== "error" && this.files[a.id] !== "loading" ? this.files[a.id] : await this.fetchFile(a);
      if (rel !== "error") openUrl(absPath(rel));
    });
  }

  // Runs a change, then reloads this card and every board copy.
  async change(cx, task, message) {
    this.busy = true;
    cx.notify();
    try {
      await task(this.client);
      bumpRev();
      if (this.role === "card") await this.loadCard(cx);
      if (message) notify({ title: "Trello", body: message, level: "success", timeout: 2500 });
    } catch (e) {
      notify({ title: "Trello", body: String(e?.message ?? e), level: "error" });
    }
    this.busy = false;
    cx.notify();
  }

  // ------------------------------------------------------------ actions

  moveCard(card, list, cx) {
    cx.spawn((cx) => this.change(cx, (t) => t.update(card.id, { idList: list.id }), `"${card.name}" → ${list.name}`));
  }

  moveSideways(card, step, cx) {
    const lists = this.lists;
    const i = lists.findIndex((l) => l.id === card.idList);
    if (lists[i + step]) this.moveCard(card, lists[i + step], cx);
  }

  openCard(card) {
    openOverlay({ mod: MOD, kind: "dialog", width: 760, height: 0.86, props: { role: "card", card: card.id } });
  }

  rename(cx) {
    const name = this.nameInput.value().trim();
    this.editing = null;
    if (!name || name === this.card.name) return cx.notify();
    cx.spawn((cx) => this.change(cx, (t) => t.update(this.card.id, { name }), "Card renamed"));
  }

  saveDesc(cx) {
    const desc = this.descInput.value();
    this.editing = null;
    cx.spawn((cx) => this.change(cx, (t) => t.update(this.card.id, { desc }), "Description saved"));
  }

  addComment(cx) {
    const text = this.commentInput.value().trim();
    if (!text) return;
    this.commentInput.set_value("");
    cx.spawn((cx) => this.change(cx, (t) => t.comment(this.card.id, text), "Comment added"));
  }

  archive(cx) {
    if (!this.confirmArchive) { this.confirmArchive = true; return cx.notify(); }
    cx.spawn(async (cx) => {
      await this.change(cx, (t) => t.update(this.card.id, { closed: true }), "Card archived");
      closeOverlay(this.overlay);
    });
  }

  toggleItem(item, cx) {
    const done = item.state === "complete";
    cx.spawn((cx) => this.change(cx, (t) => t.setCheckItem(this.card.id, item.id, !done)));
  }

  // Types a prompt about this card into an agent's terminal (and presses Enter).
  sendToAgent(agent) {
    const c = this.card;
    const prints = (c.attachments ?? []).some((a) => a.isUpload && isImage(a)) ? ` Its images (screenshots): trello attachments ${c.shortLink} (downloads them and prints their paths).` : "";
    const text = `Look at the Trello card "${c.name}" (${c.url}). Read it with: trello card ${c.shortLink}.${prints}`;
    hc(["send", agent.address, text]).then((r) => {
      if (r.code !== 0) notify({ title: "Trello", body: r.stderr || "Could not send it.", level: "error" });
      else {
        notify({ title: "Trello", body: `Card sent to ${agent.app ?? agent.title}`, level: "success", timeout: 2500 });
        run("agent.focus", { terminal: agent.address });
      }
    });
    closeOverlay(this.overlay);
  }

  createCard(cx) {
    const name = this.nameInput.value().trim();
    if (!name) return;
    cx.spawn(async (cx) => {
      await this.withClient(cx, (t) => t.create(props().list.id, name));
      if (this.error) return cx.notify();
      bumpRev();
      closeOverlay(this.overlay);
    });
  }

  login(cx) {
    const apiKey = this.keyInput.value().trim();
    const token = this.tokenInput.value().trim();
    if (!isApiKey(apiKey)) { this.error = "An API key has 32 characters (0-9, a-f)."; return cx.notify(); }
    if (!token) { this.error = "Paste the token from the authorization page."; return cx.notify(); }
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const me = await new Trello({ apiKey, token }).me();
        await saveConfig({ TRELLO_API_KEY: apiKey, TRELLO_TOKEN: token });
        notify({ title: "Trello", body: `Conectado como ${me.fullName}`, level: "success", timeout: 3000 });
        bumpRev();
        closeOverlay(this.overlay);
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.busy = false;
      cx.notify();
    });
  }

  // ------------------------------------------------------------ views

  render(cx) {
    switch (this.role) {
      case "card": return this.renderCard(cx);
      case "boards": return this.renderBoards();
      case "image": return this.renderImage();
      case "new": return this.renderNew();
      case "login": return this.renderLogin();
      default: return this.renderBoard(cx);
    }
  }

  // Shared state changed (another copy edited something, or picked another board): reload.
  watchShared(cx) {
    if (checking()) return;
    const pick = shared("trello.pick");
    if (pick && pick.n !== this.seenPick) {
      this.seenPick = pick.n;
      if (pick.target === this.copyId) {
        this.wantBoard = pick.board;
        cx.spawn((cx) => this.loadBoard(cx));
        return;
      }
    }
    const rev = shared("trello.rev") ?? 0;
    if (rev !== this.seenRev) {
      this.seenRev = rev;
      cx.spawn((cx) => this.loadBoard(cx, { quiet: true }));
    }
  }

  message(text, extra) {
    const t = theme();
    return v_flex().size_full().items_center().justify_center().gap(12).bg(t.background).p(24)
      .child(div().text_color(t.muted).text_size(13).whitespace_normal().child(text))
      .when(Boolean(extra), (el) => el.child(extra));
  }

  matches(card) {
    const f = this.filter;
    if (!f) return true;
    return card.name.toLowerCase().includes(f)
      || (card.labels ?? []).some((l) => (l.name ?? "").toLowerCase().includes(f))
      || (card.members ?? []).some((m) => m.fullName.toLowerCase().includes(f) || m.username.toLowerCase().includes(f));
  }

  async nextBoard(cx) {
    let next = null;
    await this.withClient(cx, async (t) => {
      const boards = await t.boards();
      next = boards[(boards.findIndex((b) => b.id === this.board?.id) + 1) % boards.length];
    });
    if (!next) return cx.notify();
    this.wantBoard = next.id;
    await this.loadBoard(cx);
  }

  renderBoard(cx) {
    const t = theme();
    if (this.error === "login") {
      return this.message("Connect your Trello account to see your boards.",
        button("login", "Connect to Trello", () => openOverlay({ mod: MOD, kind: "dialog", width: 520, props: { role: "login" } }), { primary: true }));
    }
    if (!this.board) {
      return this.message(this.loading ? "Loading…" : (this.error ?? ""),
        this.error ? button("retry", "Try again", (_e, cx) => cx.spawn((cx) => this.loadBoard(cx))) : null);
    }

    const header = h_flex().h(46).px(12).gap(8).items_center().flex_none().bg(t.chrome).border_b_1().border_color(t.border)
      .child(h_flex().id("board-pick").gap(6).items_center().px(8).h(30).rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(() => openOverlay({ mod: MOD, kind: "popup", width: 320, props: { role: "boards", target: this.copyId, current: this.board.id } }))
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child(this.board.name))
        .child(div().text_size(11).text_color(t.dim).child("▾")))
      .child(Input.new(this.filterInput).w(260).h(30).px(8).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground))
      .child(div().flex_1())
      .when(this.loading || this.busy, (el) => el.child(div().text_size(12).text_color(t.dim).frames(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"], 90)))
      .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(t.blocked).truncate().child(this.error)))
      .child(button("reload", "Refresh", (_e, cx) => cx.spawn((cx) => this.loadBoard(cx, { quiet: true }))))
      .child(button("browser", "Open in Trello", () => openUrl(this.board.url)))
      .child(button("account", "Account", () => openOverlay({ mod: MOD, kind: "dialog", width: 520, props: { role: "login" } })));

    // The scrolling area needs a bounded size (flex_1 + min_w/min_h 0), or it grows to fit every
    // column and never overflows; each column is full height so its cards scroll inside it.
    const columns = div().id("columns").flex_1().min_h(0).w_full().min_w(0).overflow_x_scrollbar()
      .child(h_flex().h_full().gap(10).p(10)
        .children(this.lists.map((l, i) => this.renderColumn(l, i, cx))));

    return v_flex().size_full().bg(t.canvas).text_color(t.foreground).child(header).child(columns);
  }

  renderColumn(list, index, _cx) {
    const t = theme();
    const cards = list.cards.filter((c) => this.matches(c));
    return v_flex().id(`col-${list.id}`).w(COLUMN).flex_none().h_full().rounded(10).bg(t.surface).border_1().border_color(t.border)
      .child(h_flex().px(12).pt(10).pb(6).gap(6).items_center()
        .child(div().flex_1().text_size(13).font_semibold().truncate().child(list.name))
        .child(div().text_size(11.5).text_color(t.dim).child(String(cards.length))))
      .child(v_flex().id(`cards-${list.id}`).flex_1().min_h(0).overflow_y_scrollbar().px(8).gap(6)
        .children(cards.map((c) => this.renderTile(c, index))))
      .child(h_flex().id(`add-${list.id}`).m(8).px(8).h(30).items_center().rounded(7).text_size(12.5).text_color(t.muted)
        .cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(() => openOverlay({ mod: MOD, kind: "dialog", width: 440, props: { role: "new", list: { id: list.id, name: list.name } } }))
        .child("+ Add a card"));
  }

  renderTile(card, listIndex) {
    const t = theme();
    const b = card.badges ?? {};
    const due = dueText(card);
    const arrow = (dir, step) => div().id(`mv-${dir}-${card.id}`).px(6).rounded(4).text_size(13).text_color(t.dim)
      .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); this.moveSideways(card, step, cx); })
      .child(dir === "l" ? "‹" : "›");
    return v_flex().id(`card-${card.id}`).p(8).gap(6).rounded(8).bg(t.background).border_1().border_color(t.border)
      .cursor_pointer().hover((s) => s.border_color(t.accent))
      .on_click(() => this.openCard(card))
      .when((card.labels ?? []).length > 0, (el) => el.child(h_flex().flex_wrap().gap(4)
        .children(card.labels.map((l) => l.name ? chip(l.name, labelColor(l.color)) : div().w(32).h(6).rounded(3).bg(labelColor(l.color))))))
      .child(div().text_size(12.8).whitespace_normal().child(card.name))
      .child(h_flex().gap(8).items_center().text_size(11.5).text_color(t.dim)
        .when(Boolean(due), (el) => el.child(div().flex_none().text_color(dueColor(card, t)).child(`◷ ${due}`)))
        .when(b.checkItems > 0, (el) => el.child(div().flex_none().text_color(b.checkItemsChecked === b.checkItems ? t.done : t.dim).child(`☑ ${b.checkItemsChecked}/${b.checkItems}`)))
        .when(b.comments > 0, (el) => el.child(div().flex_none().child(`✎ ${b.comments}`)))
        .when(Boolean(b.description), (el) => el.child(div().flex_none().child("≡")))
        .child(div().flex_1())
        .when(listIndex > 0, (el) => el.child(arrow("l", -1)))
        .when(listIndex < this.lists.length - 1, (el) => el.child(arrow("r", 1))))
      .when((card.members ?? []).length > 0, (el) => el.child(h_flex().gap(4).justify_end()
        .children(card.members.map((m) => div().size(20).rounded_full().bg(t.raised).flex().items_center().justify_center()
          .text_size(9.5).font_semibold().text_color(t.foreground).child(m.initials ?? m.username.slice(0, 2).toUpperCase())))));
  }

  renderCard(cx) {
    const t = theme();
    const c = this.card;
    if (!c) return this.message(this.loading ? "Loading card…" : (this.error ?? ""));
    const section = (title) => div().pt(16).pb(6).text_size(11.5).font_semibold().text_color(t.dim).child(title.toUpperCase());
    const comments = (c.actions ?? []).filter((a) => a.type === "commentCard");

    const title = this.editing === "name"
      ? h_flex().gap(8).items_center()
        .child(Input.new(this.nameInput).flex_1().h(34).px(10).rounded(7).border_1().border_color(t.accent).bg(t.background).text_size(15))
        .child(button("name-save", "Save", (_e, cx) => this.rename(cx), { primary: true }))
        .child(button("name-cancel", "Cancel", (_e, cx) => { this.editing = null; cx.notify(); }))
      : h_flex().gap(8).items_start()
        .child(div().id("card-title").flex_1().text_size(17).font_semibold().whitespace_normal().cursor_pointer()
          .on_click((_e, cx) => { this.editing = "name"; this.nameInput.set_value(c.name); this.nameInput.focus(); cx.notify(); })
          .child(c.name))
        .child(button("close", "✕", () => closeOverlay(this.overlay)));

    const lists = h_flex().flex_wrap().gap(6).children(this.lists.map((l) => {
      const here = l.id === c.idList;
      return div().id(`to-${l.id}`).px(10).h(26).flex().items_center().rounded(13).text_size(12)
        .border_1().border_color(here ? t.accent : t.input).bg(here ? t.accent : t.raised)
        .text_color(here ? t.accent_foreground : t.foreground)
        .when(!here, (el) => el.cursor_pointer().hover((s) => s.opacity(0.8)).on_click((_e, cx) => this.moveCard(c, l, cx)))
        .child(l.name);
    }));

    const meta = h_flex().flex_wrap().gap(6).items_center()
      .children((c.labels ?? []).map((l) => chip(l.name || l.color, labelColor(l.color))))
      .when(Boolean(c.due), (el) => el.child(div().text_size(12).text_color(dueColor(c, t)).child(`◷ ${dueText(c)}${c.dueComplete ? " (complete)" : ""}`)))
      .children((c.members ?? []).map((m) => div().text_size(12).text_color(t.muted).child(`@${m.username}`)));

    const desc = this.editing === "desc"
      ? v_flex().gap(8)
        .child(Textarea.new(this.descInput).h(180).p(8).rounded(7).border_1().border_color(t.accent).bg(t.background).text_size(12.8))
        .child(h_flex().gap(8)
          .child(button("desc-save", "Save", (_e, cx) => this.saveDesc(cx), { primary: true }))
          .child(button("desc-cancel", "Cancel", (_e, cx) => { this.editing = null; cx.notify(); })))
      : v_flex().id("desc").p(10).rounded(7).bg(t.surface).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.editing = "desc"; this.descInput.set_value(c.desc ?? ""); this.descInput.focus(); cx.notify(); })
        .child(c.desc?.trim()
          ? TextView.markdown("desc-md", c.desc).text_size(12.8)
          : div().text_size(12.8).text_color(t.dim).child("No description. Click to write one."));

    const checklists = (c.checklists ?? []).map((cl) => {
      const items = [...cl.checkItems].sort((a, b) => a.pos - b.pos);
      const done = items.filter((i) => i.state === "complete").length;
      return v_flex().gap(2)
        .child(section(`${cl.name} (${done}/${items.length})`))
        .children(items.map((item) => {
          const checked = item.state === "complete";
          return h_flex().id(`ci-${item.id}`).gap(8).px(6).py(4).items_start().rounded(6).cursor_pointer()
            .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.toggleItem(item, cx))
            .child(div().text_size(13).text_color(checked ? t.done : t.muted).child(checked ? "☑" : "☐"))
            .child(div().flex_1().text_size(12.8).whitespace_normal().text_color(checked ? t.dim : t.foreground).child(item.name));
        }));
    });

    const images = (c.attachments ?? []).filter((a) => a.isUpload && isImage(a));
    const others = (c.attachments ?? []).filter((a) => !(a.isUpload && isImage(a)));
    const thumb = (a) => {
      const f = this.files[a.id];
      const ready = f && f !== "loading" && f !== "error";
      return v_flex().id(`img-${a.id}`).w(208).gap(4).p(4).rounded(8).bg(t.surface).border_1().border_color(t.border)
        .cursor_pointer().hover((s) => s.border_color(t.accent))
        .on_click(() => ready && openOverlay({ mod: MOD, kind: "dialog", width: 0.92, height: 0.9, props: { role: "image", rel: f, name: a.name } }))
        .child(ready ? image(f).w(198).h(124).rounded(6)
          : div().w(198).h(124).rounded(6).bg(t.background).flex().items_center().justify_center().text_size(11.5).text_color(t.dim)
            .child(f === "error" ? "Could not download" : "Downloading…"))
        .child(div().px(2).text_size(11.5).text_color(t.muted).truncate().child(a.name));
    };
    const attachments = [
      ...(images.length ? [h_flex().flex_wrap().gap(8).children(images.map(thumb))] : []),
      ...others.map((a) => div().id(`att-${a.id}`).text_size(12.5).text_color(t.accent).cursor_pointer()
        .hover((s) => s.opacity(0.8)).on_click((_e, cx) => this.openAttachment(a, cx)).child(`↗ ${a.name}`)),
    ];

    const agentList = agents();
    const picker = this.picking
      ? v_flex().gap(4).p(8).rounded(8).bg(t.surface).border_1().border_color(t.border)
        .child(div().text_size(11.5).text_color(t.dim).child(agentList.length ? "Send to which agent?" : "No agents open."))
        .children(agentList.map((a) => h_flex().id(`ag-${a.address}`).gap(8).px(8).h(28).items_center().rounded(6).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click(() => this.sendToAgent(a))
          .child(div().text_size(12.5).font_semibold().child(a.app ?? a.title))
          .child(div().text_size(11.5).text_color(t.dim).truncate().child(`${a.space_name} · ${a.tab_name || "tab " + a.tab_index}`))))
      : null;

    const actions = h_flex().gap(8).pt(16).flex_wrap()
      .child(button("agent", "Send to agent", (_e, cx) => { this.picking = !this.picking; cx.notify(); }, { primary: true }))
      .child(button("open", "Open in Trello", () => openUrl(c.url)))
      .child(div().flex_1())
      .child(button("archive", this.confirmArchive ? "Confirm archive" : "Archive", (_e, cx) => this.archive(cx), { danger: true }));

    return v_flex().id("card-dialog").track_focus(this.handle).size_full().bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => { if (e.key === "escape" && !this.editing) { closeOverlay(this.overlay); cx.stop_propagation(); } })
      .child(v_flex().id("card-scroll").flex_1().min_h(0).overflow_y_scrollbar().p(20).gap(4)
        .child(title)
        .child(div().pt(4).text_size(12).text_color(t.dim).child(`in list ${c.list?.name ?? ""} · ${c.shortLink}`))
        .child(section("List"))
        .child(lists)
        .when((c.labels ?? []).length + (c.members ?? []).length > 0 || Boolean(c.due), (el) => el.child(section("Details")).child(meta))
        .child(section("Description"))
        .child(desc)
        .children(checklists)
        .when(attachments.length > 0, (el) => el.child(section("Attachments")).children(attachments))
        .child(section(`Comments (${comments.length})`))
        .child(v_flex().gap(8)
          .child(Textarea.new(this.commentInput).h(70).p(8).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(12.8))
          .child(h_flex().child(button("comment", "Comment", (_e, cx) => this.addComment(cx), { primary: true }))))
        .children(comments.map((a) => v_flex().gap(4).pt(10)
          .child(h_flex().gap(8)
            .child(div().text_size(12.5).font_semibold().child(a.memberCreator?.fullName ?? "?"))
            .child(div().text_size(11.5).text_color(t.dim).child(dateTime(a.date))))
          .child(v_flex().p(8).rounded(7).bg(t.surface).child(TextView.markdown(`cm-${a.id}`, a.data.text).text_size(12.5)))))
        .child(actions)
        .when(Boolean(picker), (el) => el.child(picker)));
  }

  renderImage() {
    const t = theme();
    const p = props();
    return v_flex().size_full().bg(t.popover).text_color(t.foreground).p(12).gap(10)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().text_size(13.5).font_semibold().truncate().child(p.name))
        .child(button("viewer", "Open in viewer", () => openUrl(absPath(p.rel))))
        .child(button("close", "✕", () => closeOverlay(this.overlay))))
      .child(div().flex_1().min_h(0).w_full().rounded(8).bg(t.background).child(image(p.rel).size_full()));
  }

  renderBoards() {
    const t = theme();
    const { target, current } = props();
    return v_flex().w_full().p(6).gap(2).bg(t.popover).text_color(t.foreground)
      .when(this.loading, (el) => el.child(div().p(8).text_size(12.5).text_color(t.dim).child("Loading…")))
      .when(Boolean(this.error), (el) => el.child(div().p(8).text_size(12.5).text_color(t.blocked).child(this.error === "login" ? "Connect your account first." : this.error)))
      .children(this.boards.map((b) => h_flex().id(`b-${b.id}`).h(32).px(10).items_center().rounded(6).cursor_pointer()
        .bg(b.id === current ? t.selected : t.popover).hover((s) => s.bg(t.hover))
        .on_click(() => {
          setShared("trello.pick", { target, board: b.id, n: Date.now() });
          closeOverlay(this.overlay);
        })
        .child(div().text_size(13).child(b.name))));
  }

  renderNew() {
    const t = theme();
    return v_flex().w_full().p(18).gap(12).bg(t.popover).text_color(t.foreground)
      .child(div().text_size(15).font_semibold().child(`New card in "${props().list.name}"`))
      .child(Input.new(this.nameInput).h(36).px(10).rounded(8).border_1().border_color(t.accent).bg(t.background).text_size(13))
      .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.error)))
      .child(h_flex().gap(8).justify_end()
        .child(button("cancel", "Cancel", () => closeOverlay(this.overlay)))
        .child(button("create", "Create", (_e, cx) => this.createCard(cx), { primary: true })));
  }

  renderLogin() {
    const t = theme();
    const field = (state) => Input.new(state).h(36).px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(13);
    const step = (n, text) => div().pt(12).text_size(12.5).text_color(t.muted).whitespace_normal().child(`${n}. ${text}`);
    return v_flex().w_full().p(20).gap(6).bg(t.popover).text_color(t.foreground)
      .child(div().text_size(16).font_semibold().child("Connect to Trello"))
      .child(step(1, "At trello.com/power-ups/admin, open your Power-Up. No Power-Up yet? Click \"New\", name it (e.g. Herdr), pick your Workspace, leave the iframe URL empty and click \"Create\". In its \"API key\" tab, generate the key and paste it below. The secret is not needed: keep it private."))
      .child(h_flex().gap(8).child(div().flex_1().child(field(this.keyInput)))
        .child(button("powerups", "Open page", () => openUrl("https://trello.com/power-ups/admin"))))
      .child(step(2, "Generate the token, click \"Allow\" and paste it below."))
      .child(h_flex().gap(8).child(div().flex_1().child(field(this.tokenInput)))
        .child(button("token", "Generate token", (_e, cx) => {
          const key = this.keyInput.value().trim();
          if (!isApiKey(key)) { this.error = "Paste the API key first."; return cx.notify(); }
          this.error = null;
          openUrl(authorizeUrl(key));
          this.tokenInput.focus();
          cx.notify();
        })))
      .child(div().pt(10).text_size(11.5).text_color(t.dim).whitespace_normal().child(`Saved to ${configPath()}, the same file the agents' trello command reads.`))
      .when(Boolean(this.error), (el) => el.child(div().pt(6).text_size(12).text_color(t.blocked).whitespace_normal().child(this.error)))
      .child(h_flex().pt(14).gap(8).justify_end()
        .child(button("cancel", "Cancel", () => closeOverlay(this.overlay)))
        .child(button("save", this.busy ? "Connecting…" : "Connect", (_e, cx) => this.login(cx), { primary: true })));
  }
}
