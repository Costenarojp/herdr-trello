// Trello board pane for the herdr terminal app (herdrdev/herdr): one column
// per list, cards as two-line tiles with their labels and badges, and a card
// view to work on a card without leaving the terminal. Press ? for the keys.
//
// It reads and writes the same credentials as the `trello` CLI and the
// Herdr desktop mod (see config.js), and asks for them when they are missing.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, saveConfig, isApiKey, authorizeUrl } from "./config.js";
import { Trello, parseDue } from "./trello.js";
import { localDateTime } from "./format.js";

const out = process.stdout;
const ESC = "\x1b[";
const REFRESH_MS = 60_000;
const SPINNER = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

// ---------- colors and text ----------

// Trello's label colors (the _light/_dark variants use the base color).
const LABEL_RGB = {
  green: "75;206;151", yellow: "226;178;3", orange: "250;165;61", red: "248;116;98",
  purple: "159;143;239", blue: "87;157;255", sky: "108;195;224", lime: "148;199;72",
  pink: "231;116;187", black: "133;144;162",
};
const ACCENT = "87;157;255";
const GREEN = "75;206;151";
const YELLOW = "226;178;3";
const RED = "248;116;98";

const sgr = (codes, s) => `${ESC}${codes}m${s}${ESC}0m`;
const bold = (s) => sgr("1", s);
const dim = (s) => sgr("2", s);
const color = (rgb, s) => (rgb ? sgr(`38;2;${rgb}`, s) : s);
const labelRgb = (c) => LABEL_RGB[String(c ?? "").replace(/_(light|dark)$/, "")];
const chip = (label) => sgr(`48;2;${labelRgb(label.color) ?? LABEL_RGB.black};38;2;29;33;37`, ` ${labelName(label)} `);
const heading = (s) => sgr(`1;38;2;${ACCENT}`, s);

// Text from Trello goes on the screen: drop control characters, so a card
// name can't move the cursor or change the terminal's settings.
const clean = (s) => String(s ?? "").replace(/\t/g, "  ").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");
const oneLine = (s) => clean(s).replace(/\s+/g, " ").trim();
const labelName = (l) => oneLine(l.name) || l.color || "label";

function fit(text, width) {
  if (width <= 0) return "";
  const s = oneLine(text);
  return s.length > width ? s.slice(0, width - 1) + "…" : s.padEnd(width);
}

function wrap(text, width) {
  const lines = [];
  for (const raw of clean(text).split("\n")) {
    let line = raw.trimEnd();
    while (line.length > width) {
      let cut = line.lastIndexOf(" ", width);
      if (cut <= 0) cut = width;
      lines.push(line.slice(0, cut));
      line = line.slice(cut).trimStart();
    }
    lines.push(line);
  }
  return lines;
}

const initials = (m) => oneLine(m.fullName || m.username).split(" ").filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

function shortDate(iso) {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

// Due date color: done green, overdue red, due within a day yellow.
function dueRgb(card) {
  if (card.dueComplete) return GREEN;
  const left = new Date(card.due) - Date.now();
  return left < 0 ? RED : left < 86_400_000 ? YELLOW : null;
}

// ---------- state ----------

const state = {
  view: "loading",      // loading | boards | board | card | error | setup
  message: "",
  boards: [],
  boardIndex: 0,
  board: null,
  lists: [],            // [{...list, cards: [...]}]
  listIndex: 0,
  cardIndex: 0,
  filter: "",
  card: null,           // the open card, in full
  cardScroll: 0,
  overlay: null,        // input | picker | help, see the dialogs below
  toast: null,          // {text, error}
  busy: false,
  frame: 0,
};

let config;
let trello;
let toastTimer;

// ---------- drawing ----------

const size = () => ({ w: out.columns || 100, h: out.rows || 30 });

function screen(lines, footer) {
  const { h, w } = size();
  const body = lines.slice(0, h - 1);
  while (body.length < h - 1) body.push("");
  let bottom;
  if (state.toast) bottom = sgr(state.toast.error ? `1;38;2;${RED}` : `1;38;2;${GREEN}`, fit(" " + state.toast.text, w));
  else bottom = sgr("7", fit(footer, w));
  out.write(ESC + "H" + body.map((l) => l + ESC + "0m" + ESC + "K").join("\n") + "\n" + bottom);
}

function visibleCards(list) {
  if (!list) return [];
  if (!state.filter) return list.cards;
  const f = state.filter.toLowerCase();
  return list.cards.filter((c) =>
    c.name.toLowerCase().includes(f)
    || (c.labels ?? []).some((l) => (l.name ?? "").toLowerCase().includes(f))
    || (c.members ?? []).some((m) => m.username.toLowerCase().includes(f) || m.fullName.toLowerCase().includes(f)));
}

const currentList = () => state.lists[state.listIndex];
const selectedCard = () => visibleCards(currentList())[state.cardIndex];

// " Trello " chip, the title, then dim extras (filter, hidden lists) and the
// spinner, all within the terminal width.
function titleBar(text, extra = "") {
  const { w } = size();
  const spin = state.busy ? " " + color(ACCENT, SPINNER[state.frame % SPINNER.length]) : "";
  const room = w - 13 - extra.length;
  const title = oneLine(text);
  const shown = room > 10 ? fit(title, Math.min(title.length, room)) : fit(title + extra, w - 13);
  return sgr(`1;48;2;${ACCENT};38;2;29;33;37`, " Trello ") + " " + bold(shown) + (room > 10 && extra ? dim(extra) : "") + spin;
}

// A card tile: labels as colored dots and the name, then the badges.
function tileLines(card, width, selected) {
  const marker = selected ? color(ACCENT, "▌") : " ";
  const dots = (card.labels ?? []).slice(0, 4);
  const dotText = dots.length ? dots.map((l) => color(labelRgb(l.color), "●")).join("") + " " : "";
  const dotLen = dots.length ? dots.length + 1 : 0;
  const name = fit(card.name, width - 1 - dotLen);
  const line1 = marker + dotText + (selected ? bold(name) : name);

  const parts = [];
  if (card.due) parts.push({ text: "◷ " + shortDate(card.due), rgb: dueRgb(card) });
  else if (card.dueComplete) parts.push({ text: "✓ done", rgb: GREEN });
  const b = card.badges ?? {};
  if (b.checkItems) parts.push({ text: `☑ ${b.checkItemsChecked}/${b.checkItems}`, rgb: b.checkItemsChecked === b.checkItems ? GREEN : null });
  if (b.comments) parts.push({ text: `✎ ${b.comments}` });
  if (b.attachments) parts.push({ text: `◫ ${b.attachments}` });
  if (b.description) parts.push({ text: "≡" });
  const room = width - 2;
  let used = 0;
  const shown = [];
  for (const p of parts) {
    const need = (shown.length ? 2 : 0) + p.text.length;
    if (used + need > room) break;
    shown.push(p);
    used += need;
  }
  const badges = shown.map((p) => (p.rgb ? color(p.rgb, p.text) : dim(p.text))).join("  ");
  const who = (card.members ?? []).map(initials).join(" ");
  const tail = who && used + 1 + who.length <= room ? " ".repeat(room - used - who.length) + dim(who) : " ".repeat(room - used);
  return [line1, marker + " " + badges + tail];
}

function boardLines() {
  const { w, h } = size();
  const visible = Math.max(1, Math.floor(w / 30));
  const colW = Math.floor(w / Math.min(visible, Math.max(1, state.lists.length)));
  const first = Math.min(Math.max(0, state.listIndex - visible + 1), Math.max(0, state.lists.length - visible));
  const cols = state.lists.slice(first, first + visible);
  const after = Math.max(0, state.lists.length - first - visible);
  const extra = (state.filter ? `   filter: "${state.filter}"` : "")
    + (first || after ? `   lists ${first + 1}-${first + Math.min(visible, state.lists.length)} of ${state.lists.length}` : "");
  const lines = [titleBar(state.board.name, extra), ""];
  if (!state.lists.length) return [...lines, dim("  This board has no open lists.")];

  const tileW = colW - 1;
  lines.push(cols.map((l, i) => {
    const active = first + i === state.listIndex;
    const label = fit(`${l.name} (${visibleCards(l).length})`, tileW - 1);
    return " " + (active ? sgr(`1;4;38;2;${ACCENT}`, label) : bold(label)) + " ";
  }).join(""));
  lines.push(cols.map(() => dim("─".repeat(tileW)) + " ").join(""));

  const slots = Math.max(1, Math.floor((h - 6) / 2));
  const rows = cols.map((l, i) => {
    const active = first + i === state.listIndex;
    const cards = visibleCards(l);
    const offset = active ? Math.max(0, state.cardIndex - slots + 1) : 0;
    const shown = cards.slice(offset, offset + slots);
    const tiles = shown.flatMap((c, k) => tileLines(c, tileW, active && offset + k === state.cardIndex));
    const hidden = cards.length - offset - shown.length;
    if (hidden > 0) tiles.push("  " + dim(fit(`⋯ ${hidden} more`, tileW - 2)));
    if (!cards.length) tiles.push("  " + dim(fit(state.filter ? "(no match)" : "(empty)", tileW - 2)));
    return tiles;
  });
  const height = Math.max(...rows.map((r) => r.length));
  for (let r = 0; r < height; r++) {
    lines.push(rows.map((tiles) => (tiles[r] ?? " ".repeat(tileW)) + " ").join(""));
  }
  return lines;
}

// The open card, rendered for the terminal width.
function cardLines() {
  const c = state.card;
  const { w } = size();
  const width = Math.max(20, w - 4);
  const lines = [titleBar(c.name), ""];
  for (const l of wrap(c.name, width)) lines.push("  " + bold(l));
  lines.push("  " + dim(`in ${oneLine(c.list?.name)} · ${oneLine(c.board?.name)} · ${c.shortLink}`));

  if (c.labels?.length) {
    let line = "  ";
    let len = 0;
    for (const l of c.labels) {
      const n = labelName(l).length + 3;
      if (len && len + n > width) { lines.push(line); line = "  "; len = 0; }
      line += chip(l) + " ";
      len += n;
    }
    lines.push(line);
  }
  const facts = [];
  if (c.due) facts.push(color(dueRgb(c), `◷ ${localDateTime(c.due)}${c.dueComplete ? " (done)" : ""}`));
  else if (c.dueComplete) facts.push(color(GREEN, "✓ complete"));
  if (c.members?.length) facts.push(c.members.map((m) => "@" + oneLine(m.username)).join(" "));
  if (facts.length) lines.push("  " + facts.join("   "));

  lines.push("", "  " + heading("DESCRIPTION"));
  if (c.desc?.trim()) for (const l of wrap(c.desc.trim(), width)) lines.push("  " + l);
  else lines.push("  " + dim("(empty: press d to write one)"));

  for (const cl of c.checklists ?? []) {
    const items = [...cl.checkItems].sort((a, b) => a.pos - b.pos);
    const done = items.filter((i) => i.state === "complete").length;
    const barW = 12;
    const fill = items.length ? Math.round((done / items.length) * barW) : 0;
    const bar = color(done === items.length && items.length ? GREEN : ACCENT, "█".repeat(fill)) + dim("░".repeat(barW - fill));
    lines.push("", "  " + heading(oneLine(cl.name).toUpperCase()) + "  " + bar + dim(` ${done}/${items.length}`));
    for (const item of items) {
      const complete = item.state === "complete";
      const text = wrap(item.name, width - 2);
      lines.push("  " + (complete ? color(GREEN, "☑ ") + dim(text[0]) : "☐ " + text[0]));
      for (const more of text.slice(1)) lines.push("    " + (complete ? dim(more) : more));
    }
  }

  if (c.attachments?.length) {
    lines.push("", "  " + heading(`ATTACHMENTS (${c.attachments.length})`) + dim("  f to open"));
    for (const a of c.attachments) lines.push("  " + dim("◫ ") + oneLine(a.name));
  }

  const comments = (c.actions ?? []).filter((a) => a.type === "commentCard");
  lines.push("", "  " + heading(`COMMENTS (${comments.length})`) + dim("  c to add"));
  for (const a of comments) {
    const edited = a.data.dateLastEdited ? ", edited" : "";
    lines.push("", "  " + bold(oneLine(a.memberCreator?.fullName ?? "?")) + dim(`  ${localDateTime(a.date)}${edited}`));
    for (const l of wrap(a.data.text, width - 2)) lines.push("    " + l);
  }
  lines.push("");
  return lines;
}

const BOARD_KEYS = [
  ["←→ ↑↓", "pick a list and a card (or h l k j)"],
  ["Enter", "open the card"],
  ["< >", "move the card to the list on the left / right"],
  ["m", "move the card to a list…"],
  ["n", "new card in this list"],
  ["c", "comment"],
  ["e", "rename"],
  ["x", "mark complete / not complete"],
  ["s", "send the card to an agent"],
  ["a", "archive"],
  ["/", "filter by name, label or member (Esc clears)"],
  ["b", "switch board"],
  ["r", "reload"],
  ["o", "open in the browser"],
  ["L", "connect another Trello account"],
  ["q", "quit"],
];
const CARD_KEYS = [
  ["↑↓ PgUp PgDn", "scroll"],
  ["e", "rename"],
  ["d", "edit the description in your editor ($VISUAL / $EDITOR)"],
  ["c", "comment"],
  ["t", "tick or untick a checklist item"],
  ["+", "add a checklist item"],
  ["l", "add or remove labels"],
  ["u", "add or remove members"],
  ["D", "set or clear the due date"],
  ["x", "mark complete / not complete"],
  ["m", "move to a list…"],
  ["f", "open an attachment (images are downloaded first)"],
  ["s", "send the card to an agent"],
  ["a", "archive"],
  ["o", "open in the browser"],
  ["r", "reload"],
  ["Esc", "back to the board"],
];

function drawOverlay(lines) {
  const { w, h } = size();
  const o = state.overlay;
  if (o.type === "input") {
    const prompt = ` ${o.label}: ${o.masked ? "•".repeat(o.value.length) : o.value}`;
    const shown = prompt.length > w - 2 ? "…" + prompt.slice(prompt.length - w + 3) : prompt;
    const box = [dim("─".repeat(w)), ...(o.hint ?? []).map((l) => dim(" " + l)), shown + color(ACCENT, "█")];
    return { lines: [...lines.slice(0, h - 1 - box.length), ...box], footer: " Enter confirm · Esc cancel · Ctrl+U clear" };
  }
  if (o.type === "help") {
    const keys = state.view === "card" ? CARD_KEYS : BOARD_KEYS;
    const box = [titleBar(state.view === "card" ? "Keys: card" : "Keys: board"), ""];
    for (const [k, what] of keys) box.push("  " + color(ACCENT, k.padEnd(14)) + what);
    return { lines: box, footer: " any key to close" };
  }
  // picker
  const items = pickerItems(o);
  const width = Math.min(w - 4, 70);
  const maxRows = Math.max(1, h - 7);
  o.index = Math.min(o.index, Math.max(0, items.length - 1));
  const start = Math.max(0, o.index - maxRows + 1);
  const box = ["", "  " + bold(fit(o.title, width)), "  " + (o.query ? color(ACCENT, "▸ " + o.query) : dim("type to filter")), "  " + dim("─".repeat(width))];
  items.slice(start, start + maxRows).forEach((item, i) => {
    const selected = start + i === o.index;
    const prefix = item.prefix ?? "";
    const text = fit(item.label, width - 3 - (item.prefixLen ?? 0));
    box.push("  " + (selected ? color(ACCENT, "▌") : " ") + prefix + (selected ? bold(text) : text) + (item.hint ? " " + dim(item.hint) : ""));
  });
  if (!items.length) box.push("   " + dim("(nothing matches)"));
  return { lines: box, footer: " ↑↓ choose · Enter confirm · Esc cancel" };
}

function draw() {
  const { w } = size();
  let lines = [];
  let footer = "";
  switch (state.view) {
    case "loading":
      lines = [titleBar(state.message || "Loading…")];
      footer = " q quit";
      break;
    case "error":
      lines = [titleBar("Something went wrong"), "", ...wrap(state.message, w - 4).map((l) => "  " + color(RED, l))];
      footer = " r retry · b boards · L connect an account · q quit";
      break;
    case "setup":
      lines = [titleBar("Connect to Trello"), "", ...state.message.split("\n").flatMap((p) => (p ? wrap(p, w - 4) : [""])).map((l) => "  " + l)];
      footer = " Esc quit";
      break;
    case "boards":
      lines = [titleBar("Pick a board"), ""];
      state.boards.forEach((b, i) => {
        const selected = i === state.boardIndex;
        const name = fit(b.name, w - 6);
        lines.push(" " + (selected ? color(ACCENT, "▌") + bold(name) : " " + name));
      });
      if (!state.boards.length) lines.push(dim("  No open boards in this account."));
      footer = " ↑↓ choose · Enter open · Esc back · q quit";
      break;
    case "board":
      lines = boardLines();
      footer = " ←→↑↓ move · Enter open · n new · c comment · / filter · b boards · ? or F1 all keys · q quit";
      break;
    case "card": {
      const all = cardLines();
      const max = Math.max(0, all.length - (size().h - 1));
      state.cardScroll = Math.min(state.cardScroll, max);
      lines = all.slice(state.cardScroll);
      footer = " e rename · d description · c comment · t tick · x complete · s send to agent · ? or F1 all keys · Esc back";
      break;
    }
  }
  if (state.overlay) ({ lines, footer } = drawOverlay(lines));
  screen(lines, footer);
}

function toast(text, error = false) {
  state.toast = { text, error };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { state.toast = null; draw(); }, error ? 6000 : 3000);
}

// ---------- data ----------

async function loadBoards() {
  state.view = "loading";
  state.message = "Loading boards…";
  draw();
  state.boards = await trello.boards();
  state.boardIndex = Math.max(0, state.boards.findIndex((b) => b.id === state.board?.id));
  state.view = "boards";
}

// silent: reload without the loading screen, keeping the selected card.
async function loadBoard(ref, { silent = false, selectId } = {}) {
  if (!silent) {
    state.view = "loading";
    state.message = "Loading the board…";
    draw();
  }
  const keep = selectId ?? selectedCard()?.id;
  const board = typeof ref === "object" ? ref : await trello.resolveBoard(ref);
  const [lists, cards] = await Promise.all([trello.lists(board.id), trello.cards(board.id)]);
  if (state.board?.id !== board.id) {
    state.listIndex = 0;
    state.cardIndex = 0;
    state.filter = "";
  }
  state.board = board;
  state.lists = lists.map((l) => ({
    ...l,
    cards: cards.filter((c) => c.idList === l.id).sort((a, b) => a.pos - b.pos),
  }));
  if (!selectCardById(keep)) {
    state.listIndex = Math.min(state.listIndex, Math.max(0, state.lists.length - 1));
    state.cardIndex = Math.min(state.cardIndex, Math.max(0, visibleCards(currentList()).length - 1));
  }
  if (state.view === "loading") state.view = "board";
}

function selectCardById(id) {
  if (!id) return false;
  for (let li = 0; li < state.lists.length; li++) {
    const ci = visibleCards(state.lists[li]).findIndex((c) => c.id === id);
    if (ci >= 0) {
      state.listIndex = li;
      state.cardIndex = ci;
      return true;
    }
  }
  return false;
}

async function openCard(card) {
  state.view = "loading";
  state.message = `Loading "${oneLine(card.name)}"…`;
  draw();
  state.card = await trello.card(card.id);
  state.cardScroll = 0;
  state.view = "card";
}

// Opens a URL or a file with the system's default app.
function openExternal(target) {
  if (!target) return;
  const [cmd, args] = process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", target]]
    : process.platform === "darwin" ? ["open", [target]] : ["xdg-open", [target]];
  spawn(cmd, args, { detached: true, stdio: "ignore" }).on("error", () => toast(`Could not run ${cmd}`, true)).unref();
}

// Runs a task with the spinner on. Errors of actions become a toast; errors
// of loads (fatal) take over the screen.
async function run(task, { fatal = true } = {}) {
  state.busy = true;
  draw();
  try {
    await task();
  } catch (e) {
    if (fatal) {
      state.view = "error";
      state.message = e.message ?? String(e);
    } else {
      toast("Error: " + oneLine(e.message ?? String(e)), true);
    }
  } finally {
    state.busy = false;
  }
  draw();
}

// ---------- dialogs ----------

function ask(label, onSubmit, { value = "", hint, masked = false } = {}) {
  state.overlay = { type: "input", label, value, hint, masked, onSubmit };
  draw();
}

// items: [{label, value, hint?, prefix?, prefixLen?}]; typing filters them.
function pick(title, items, onPick, index = 0) {
  state.overlay = { type: "picker", title, items, index, query: "", onPick };
  draw();
}

function pickerItems(o) {
  if (!o.query) return o.items;
  const q = o.query.toLowerCase();
  return o.items.filter((i) => i.label.toLowerCase().includes(q) || (i.hint ?? "").toLowerCase().includes(q));
}

function confirm(title, onYes) {
  pick(title, [{ label: "No", value: false }, { label: "Yes", value: true }], (v) => v && onYes());
}

// ---------- card actions ----------

// After a change: reload the board and, when the card is open, the card.
async function afterChange(cardId, message) {
  await loadBoard(state.board, { silent: true, selectId: cardId });
  if (state.view === "card" && state.card?.id === cardId) state.card = await trello.card(cardId);
  toast(message);
}

const act = (task) => run(task, { fatal: false });

function moveCard(card, toList) {
  return act(async () => {
    await trello.moveCard(card.id, toList.id);
    await afterChange(card.id, `"${oneLine(card.name)}" → ${oneLine(toList.name)}`);
  });
}

function moveCardPicker(card) {
  const items = state.lists.filter((l) => l.id !== card.idList).map((l) => ({ label: oneLine(l.name), value: l }));
  pick(`Move "${oneLine(card.name)}" to`, items, (l) => moveCard(card, l));
}

function moveCardSideways(card, step) {
  const from = state.lists.findIndex((l) => l.id === card.idList);
  const to = state.lists[from + step];
  if (to) moveCard(card, to);
}

function commentCard(card) {
  ask(`Comment on "${oneLine(card.name)}"`, (text) => {
    if (!text.trim()) return;
    act(async () => {
      await trello.comment(card.id, text.trim());
      await afterChange(card.id, "Comment added");
    });
  });
}

function renameCard(card) {
  ask("New name", (name) => {
    if (!name.trim() || name.trim() === card.name) return;
    act(async () => {
      await trello.updateCard(card.id, { name: name.trim() });
      await afterChange(card.id, "Card renamed");
    });
  }, { value: oneLine(card.name) });
}

function toggleComplete(card) {
  act(async () => {
    const c = await trello.updateCard(card.id, { dueComplete: !card.dueComplete });
    await afterChange(card.id, c.dueComplete ? "Marked complete" : "Marked not complete");
  });
}

function archiveCard(card) {
  confirm(`Archive "${oneLine(card.name)}"?`, () => act(async () => {
    await trello.updateCard(card.id, { closed: true });
    if (state.view === "card") state.view = "board";
    await loadBoard(state.board, { silent: true });
    toast("Card archived");
  }));
}

function newCard(list) {
  ask(`New card in "${oneLine(list.name)}"`, (name) => {
    if (!name.trim()) return;
    act(async () => {
      const card = await trello.createCard(list.id, name.trim());
      state.filter = "";
      await afterChange(card.id, "Card created");
    });
  });
}

function toggleChecklist(card) {
  const items = [];
  for (const cl of card.checklists ?? []) {
    for (const item of [...cl.checkItems].sort((a, b) => a.pos - b.pos)) {
      const done = item.state === "complete";
      items.push({ label: oneLine(item.name), hint: oneLine(cl.name), prefix: done ? color(GREEN, "☑ ") : "☐ ", prefixLen: 2, value: { item, done } });
    }
  }
  if (!items.length) return toast("This card has no checklist: + adds an item", true);
  pick("Tick or untick", items, ({ item, done }) => act(async () => {
    await trello.setCheckItem(card.id, item.id, !done);
    await afterChange(card.id, done ? "Item unticked" : "Item done");
  }));
}

function addCheckItem(card) {
  const lists = card.checklists ?? [];
  const add = (checklist) => ask(`New item in "${checklist ? oneLine(checklist.name) : "Checklist"}"`, (text) => {
    if (!text.trim()) return;
    act(async () => {
      const cl = checklist ?? await trello.addChecklist(card.id, "Checklist");
      await trello.addCheckItem(cl.id, text.trim());
      await afterChange(card.id, "Item added");
    });
  });
  if (lists.length <= 1) return add(lists[0]);
  pick("Add the item to", lists.map((cl) => ({ label: oneLine(cl.name), value: cl })), add);
}

function editLabels(card) {
  act(async () => {
    const labels = await trello.boardLabels(card.idBoard);
    const on = new Set(card.idLabels ?? (card.labels ?? []).map((l) => l.id));
    const items = labels.map((l) => ({
      label: labelName(l),
      prefix: (on.has(l.id) ? color(GREEN, "✓ ") : "  ") + color(labelRgb(l.color), "● "),
      prefixLen: 4,
      value: l,
    }));
    if (!items.length) return toast("This board has no labels", true);
    pick("Add or remove a label", items, (l) => act(async () => {
      if (on.has(l.id)) await trello.removeLabel(card.id, l.id);
      else await trello.addLabel(card.id, l.id);
      await afterChange(card.id, `${on.has(l.id) ? "Removed" : "Added"} label "${labelName(l)}"`);
    }));
  });
}

function editMembers(card) {
  act(async () => {
    const members = await trello.boardMembers(card.idBoard);
    const on = new Set(card.idMembers ?? (card.members ?? []).map((m) => m.id));
    const items = members.map((m) => ({
      label: `${oneLine(m.fullName)} (@${oneLine(m.username)})`,
      prefix: on.has(m.id) ? color(GREEN, "✓ ") : "  ",
      prefixLen: 2,
      value: m,
    }));
    pick("Add or remove a member", items, (m) => act(async () => {
      if (on.has(m.id)) await trello.removeMember(card.id, m.id);
      else await trello.addMember(card.id, m.id);
      await afterChange(card.id, `${on.has(m.id) ? "Removed" : "Added"} @${oneLine(m.username)}`);
    }));
  });
}

function editDue(card) {
  ask("Due date", (text) => {
    if (!text.trim()) return;
    act(async () => {
      const c = await trello.updateCard(card.id, { due: parseDue(text) });
      await afterChange(card.id, c.due ? `Due ${localDateTime(c.due)}` : "Due date cleared");
    });
  }, {
    value: card.due ? localDateTime(card.due) : "",
    hint: ["YYYY-MM-DD or YYYY-MM-DD HH:MM (local time), or none to clear it"],
  });
}

// The terminal goes back to normal while the editor runs, then the pane
// takes it over again.
function leaveScreen() {
  process.stdin.setRawMode?.(false);
  process.stdin.pause();
  out.write(ESC + "?7h" + ESC + "?25h" + ESC + "?1049l");
}

function enterScreen() {
  out.write(ESC + "?1049h" + ESC + "?25l" + ESC + "?7l" + ESC + "2J");
  process.stdin.setRawMode?.(true);
  process.stdin.resume();
}

function runEditor(file) {
  const chosen = process.env.VISUAL || process.env.EDITOR;
  const editors = chosen ? [chosen] : process.platform === "win32" ? ["notepad"] : ["nano", "vi"];
  for (const editor of editors) {
    const r = spawnSync(`${editor} "${file}"`, { stdio: "inherit", shell: true });
    if (r.status === 0) return;
    if (r.status !== 127 || editor === editors.at(-1)) throw new Error(`${editor} exited with ${r.status ?? r.signal}`);
  }
}

function editDescription(card) {
  const dir = join(tmpdir(), "herdr-trello");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${card.shortLink}-description.md`);
  writeFileSync(file, card.desc ?? "");
  let text;
  leaveScreen();
  try {
    runEditor(file);
    text = readFileSync(file, "utf8").replace(/\r\n/g, "\n").trimEnd();
  } catch (e) {
    enterScreen();
    return toast("Error: " + oneLine(e.message), true);
  } finally {
    rmSync(file, { force: true });
  }
  enterScreen();
  if (text === (card.desc ?? "").trimEnd()) return toast("Description unchanged");
  act(async () => {
    await trello.updateCard(card.id, { desc: text });
    await afterChange(card.id, "Description saved");
  });
}

// Uploaded files need the OAuth header, so they are downloaded to the same
// cache the CLI uses (trello attachments) and opened from there.
function openAttachment(card) {
  act(async () => {
    const attachments = await trello.attachments(card.id);
    if (!attachments.length) return toast("This card has no attachments", true);
    pick("Open an attachment", attachments.map((a) => ({
      label: oneLine(a.name),
      hint: a.isUpload ? `${Math.max(1, Math.round((a.bytes ?? 0) / 1024))} KB` : "link",
      value: a,
    })), (a) => act(async () => {
      if (!a.isUpload) return openExternal(a.url);
      const dir = join(homedir(), ".cache", "herdr-trello", card.shortLink);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${a.id.slice(-6)}-${a.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")}`);
      if (!existsSync(file)) writeFileSync(file, await trello.download(a.url));
      openExternal(file);
      toast(`Opened ${oneLine(a.name)}`);
    }));
  });
}

// ---------- sending a card to an agent (herdr's CLI) ----------

function herdr(args) {
  const bin = process.env.HERDR_BIN_PATH ?? "herdr";
  const r = spawnSync(bin, args, { encoding: "utf8", timeout: 10_000 });
  if (r.error) throw new Error(`Could not run ${bin}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(oneLine(r.stderr || r.stdout) || `${bin} ${args.join(" ")} failed`);
  return r.stdout;
}

const str = (v) => (typeof v === "string" && v ? v : null);

// `herdr agent list` answers JSON. An agent is addressed by the pane that
// hosts it (or its unique name), see `herdr agent prompt`.
function listAgents() {
  let data;
  try {
    data = JSON.parse(herdr(["agent", "list"]));
  } catch (e) {
    if (e instanceof SyntaxError) throw new Error("`herdr agent list` did not answer JSON");
    throw e;
  }
  const items = [data, data?.agents, data?.result, data?.result?.agents, data?.data].find(Array.isArray) ?? [];
  return items.map((a) => {
    const target = str(a.pane_id) ?? str(a.pane?.id) ?? str(a.pane) ?? str(a.name) ?? str(a.id);
    const label = [a.name, a.agent, a.kind, a.agent_session?.agent, a.status, a.terminal_title_stripped ?? a.terminal_title]
      .map(str).filter(Boolean).map(oneLine).join(" · ");
    return { target, label: label || target };
  }).filter((a) => a.target && a.target !== process.env.HERDR_PANE_ID);
}

function agentPrompt(card) {
  const name = oneLine(card.name);
  let text = `Look at the Trello card "${name}" (${card.url}). Read it with: trello card ${card.shortLink}.`;
  if ((card.badges?.attachments ?? card.attachments?.length ?? 0) > 0) {
    text += ` Its attachments (screenshots): trello attachments ${card.shortLink} (downloads them and prints their paths).`;
  }
  return text;
}

function sendToAgent(card) {
  act(async () => {
    const agents = listAgents();
    if (!agents.length) return toast("No agents running in herdr", true);
    pick(`Send "${oneLine(card.name)}" to`, agents.map((a) => ({ label: a.label, hint: a.target !== a.label ? a.target : "", value: a })),
      (a) => act(async () => {
        herdr(["agent", "prompt", a.target, agentPrompt(card)]);
        toast(`Sent to ${a.label}`);
      }));
  });
}

// ---------- connecting an account ----------

function startSetup() {
  state.view = "setup";
  state.message = [
    "To show your boards, this pane needs a Trello API key and a token.",
    "",
    "1. Open https://trello.com/power-ups/admin (signed in to Trello).",
    "   No Power-Up yet? Click \"New\", name it (e.g. Herdr), pick your Workspace, leave the iframe URL empty and click \"Create\".",
    "2. In the Power-Up, open the \"API key\" tab and click \"Generate a new API key\".",
    "   Paste the API key below (32 characters). The secret on that page is not needed: keep it private.",
  ].join("\n");
  const askKey = () => ask("API key", (key) => {
    key = key.trim();
    if (!isApiKey(key)) {
      toast("That is not an API key (32 characters, 0-9 and a-f)", true);
      return askKey();
    }
    askToken(key);
  }, { value: config.apiKey ?? "" });
  askKey();
}

function askToken(apiKey) {
  const url = authorizeUrl(apiKey);
  openExternal(url);
  state.view = "setup";
  state.message = [
    "3. Your browser opened Trello's authorize page for \"herdr Trello\". Click \"Allow\" and paste the token it shows below.",
    "",
    "If the browser did not open, go to:",
    url,
    "",
    "The token gives read and write access to your Trello account: treat it like a password.",
  ].join("\n");
  ask("Token", (token) => {
    token = token.trim();
    act(async () => {
      const client = new Trello({ apiKey, token });
      const me = await client.me();
      const file = saveConfig({ TRELLO_API_KEY: apiKey, TRELLO_TOKEN: token });
      config = { ...config, apiKey, token };
      trello = client;
      await loadBoards();
      toast(`Connected as ${oneLine(me.fullName)}. Saved to ${file}`);
    }).then(() => {
      if (state.view === "setup") {
        toast("Trello refused that token: generate a new one and paste it again", true);
        askToken(apiKey);
      }
    });
  }, { masked: true });
}

// ---------- keys ----------

function quit() {
  out.write(ESC + "?7h" + ESC + "?25h" + ESC + "?1049l");
  process.exit(0);
}

const KEYS = {
  up: ["\x1b[A", "\x1bOA", "k"],
  down: ["\x1b[B", "\x1bOB", "j"],
  left: ["\x1b[D", "\x1bOD", "h"],
  right: ["\x1b[C", "\x1bOC", "l"],
  enter: ["\r", "\n"],
  back: ["\x1b", "\x7f", "\b"],
  pageUp: ["\x1b[5~"],
  pageDown: ["\x1b[6~", " "],
  home: ["\x1b[H", "\x1b[1~", "g"],
  end: ["\x1b[F", "\x1b[4~", "G"],
};
const is = (key, name) => KEYS[name].includes(key);

function onOverlayKey(key) {
  const o = state.overlay;
  if (key === "\x03") return quit();
  if (o.type === "help") {
    state.overlay = null;
    return draw();
  }
  if (key === "\x1b") {
    state.overlay = null;
    if (state.view === "setup") {
      if (!trello) return quit();
      state.view = state.board ? "board" : "boards";
    }
    return draw();
  }
  if (o.type === "input") {
    const newline = key.search(/[\r\n]/);
    if (newline >= 0 && !key.startsWith("\x1b")) {
      // Text and Enter can arrive in one chunk (fast typing, paste, agents).
      o.value += key.slice(0, newline).replace(/[\x00-\x1f\x7f]/g, "");
      state.overlay = null;
      o.onSubmit(o.value);
      return draw();
    }
    if (key === "\x7f" || key === "\b") o.value = o.value.slice(0, -1);
    else if (key === "\x15") o.value = "";
    else if (!key.startsWith("\x1b")) o.value += key.replace(/[\x00-\x1f\x7f]/g, "");
    return draw();
  }
  // picker: arrows choose, typing filters
  const items = pickerItems(o);
  if (key === "\x1b[A" || key === "\x1bOA") o.index = Math.max(0, o.index - 1);
  else if (key === "\x1b[B" || key === "\x1bOB") o.index = Math.min(items.length - 1, o.index + 1);
  else if (is(key, "enter")) {
    if (items[o.index]) {
      state.overlay = null;
      o.onPick(items[o.index].value);
    }
  } else if (key === "\x7f" || key === "\b") {
    o.query = o.query.slice(0, -1);
    o.index = 0;
  } else if (!key.startsWith("\x1b")) {
    o.query += key.replace(/[\x00-\x1f\x7f]/g, "");
    o.index = 0;
  }
  draw();
}

function cardKeys(key, card) {
  if (key === "c") return commentCard(card), true;
  if (key === "e") return renameCard(card), true;
  if (key === "m") return moveCardPicker(card), true;
  if (key === "x") return toggleComplete(card), true;
  if (key === "s") return sendToAgent(card), true;
  if (key === "a") return archiveCard(card), true;
  return false;
}

function onKey(key) {
  if (state.overlay) return onOverlayKey(key);
  if (key === "\x03") return quit();
  if (state.view === "setup") return;
  if (key === "q") return quit();
  if (state.busy) return;
  if ((key === "?" || key === "\x1bOP" || key === "\x1b[11~") && (state.view === "board" || state.view === "card")) {
    state.overlay = { type: "help" };
    return draw();
  }

  switch (state.view) {
    case "error":
      if (key === "L") return startSetup();
      if (!trello) return;
      if (key === "r") return run(() => (state.board ? loadBoard(state.board) : loadBoards()));
      if (key === "b") return run(loadBoards);
      return;

    case "boards":
      if (is(key, "up")) state.boardIndex = Math.max(0, state.boardIndex - 1);
      if (is(key, "down")) state.boardIndex = Math.min(state.boards.length - 1, state.boardIndex + 1);
      if (is(key, "enter") && state.boards[state.boardIndex]) return run(() => loadBoard(state.boards[state.boardIndex]));
      if (is(key, "back") && state.board) state.view = "board";
      return draw();

    case "board": {
      const list = currentList();
      const card = selectedCard();
      const count = visibleCards(list).length;
      if (is(key, "left")) { state.listIndex = Math.max(0, state.listIndex - 1); state.cardIndex = 0; }
      if (is(key, "right")) { state.listIndex = Math.min(state.lists.length - 1, state.listIndex + 1); state.cardIndex = 0; }
      if (is(key, "up")) state.cardIndex = Math.max(0, state.cardIndex - 1);
      if (is(key, "down")) state.cardIndex = Math.max(0, Math.min(count - 1, state.cardIndex + 1));
      if (is(key, "home")) state.cardIndex = 0;
      if (is(key, "end")) state.cardIndex = Math.max(0, count - 1);
      if (key === "\x1b" && state.filter) { state.filter = ""; state.cardIndex = 0; }
      if (key === "r") return run(() => loadBoard(state.board));
      if (key === "b") return run(loadBoards);
      if (key === "L") return startSetup();
      if (key === "o") openExternal(card?.url ?? state.board.url);
      if (key === "/") return ask("Filter (name, label, member)", (f) => { state.filter = f.trim(); state.cardIndex = 0; draw(); }, { value: state.filter });
      if (key === "n" && list) return newCard(list);
      if (card) {
        if (is(key, "enter")) return run(() => openCard(card));
        if (key === "<" || key === ",") return moveCardSideways(card, -1);
        if (key === ">" || key === ".") return moveCardSideways(card, 1);
        if (cardKeys(key, card)) return;
      }
      return draw();
    }

    case "card": {
      const card = state.card;
      const page = size().h - 2;
      if (is(key, "up")) state.cardScroll = Math.max(0, state.cardScroll - 1);
      if (is(key, "down")) state.cardScroll += 1;
      if (is(key, "pageDown")) state.cardScroll += page;
      if (is(key, "pageUp")) state.cardScroll = Math.max(0, state.cardScroll - page);
      if (is(key, "home")) state.cardScroll = 0;
      if (is(key, "end")) state.cardScroll = Number.MAX_SAFE_INTEGER;
      if (key === "o") openExternal(card.url);
      if (key === "r") return act(async () => { state.card = await trello.card(card.id); });
      if (key === "d") return editDescription(card);
      if (key === "t") return toggleChecklist(card);
      if (key === "+") return addCheckItem(card);
      if (key === "l") return editLabels(card);
      if (key === "u") return editMembers(card);
      if (key === "D") return editDue(card);
      if (key === "f") return openAttachment(card);
      if (cardKeys(key, card)) return;
      if (is(key, "back")) state.view = "board";
      return draw();
    }
  }
}

// ---------- start ----------

if (!process.stdin.isTTY || !out.isTTY) {
  console.error("The Trello pane needs a terminal. For scripts and agents, use the trello CLI.");
  process.exit(1);
}

config = loadConfig();
enterScreen();
process.stdin.setEncoding("utf8");
process.stdin.on("data", onKey);
out.on("resize", draw);
process.on("SIGTERM", quit);
process.on("uncaughtException", (e) => {
  out.write(ESC + "?7h" + ESC + "?25h" + ESC + "?1049l");
  console.error(e.stack ?? String(e));
  process.exit(1);
});

// The spinner turns while something loads.
setInterval(() => {
  if (!state.busy) return;
  state.frame++;
  draw();
}, 90);

// The board reloads by itself to show changes made by others (or by agents).
setInterval(() => {
  if (state.view === "board" && !state.overlay && !state.busy) {
    loadBoard(state.board, { silent: true }).then(draw, () => {});
  }
}, REFRESH_MS);

if (!config.apiKey || !config.token) {
  startSetup();
} else {
  trello = new Trello(config);
  run(() => (config.defaultBoard ? loadBoard(config.defaultBoard) : loadBoards()));
}
