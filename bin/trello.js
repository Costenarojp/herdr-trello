#!/usr/bin/env node
// trello: Trello from the command line, made for people and coding agents.
// Run `trello help` for the commands.

import { createInterface } from "node:readline/promises";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, saveConfig, isApiKey, authorizeUrl, missingCredentialsMessage } from "../src/config.js";
import { Trello, TrelloError, cardRef, findList, findOne, parseDue } from "../src/trello.js";
import { formatCard, formatCardLine, formatDue, localDateTime } from "../src/format.js";

const HELP = `trello: browse Trello boards, lists and cards

Usage: trello <command> [args] [--json]

Read:
  boards                         Boards you can see
  lists  [--board B]             Lists of a board
  cards  [--board B] [--list L]  Open cards, grouped by list
  card   <card>                  One card: description, checklists, comments
  attachments <card> [--dir D] [--all]
                                 Download the card's images (prints, screenshots)
                                 and print their local paths; --all: every file
  search <text> [--board B]      Search cards (Trello search syntax)
  labels  [--board B]            Labels of a board
  members [--board B]            Members of a board

Write:
  comment <card> <text | --file F>        Add a comment to a card
  edit-comment   <card> <comment> <text | --file F>
                                 Replace the text of one of your comments
  delete-comment <card> <comment>         Delete one of your comments
                                 (<comment> is its id, shown by \`card\`,
                                 or last: your newest comment on the card)
  move    <card> <list>          Move a card to another list of its board
  create  <list> <name> [--board B] [--desc D]   Create a card
  edit    <card> [--name N] [--desc D | --desc-file F]
                                 Rename a card or replace its description
                                 (F is a file, or - for stdin)
  check   <card> <item> [--checklist C]   Mark a checklist item done
  uncheck <card> <item> [--checklist C]   Mark it not done
  checklist <card> <name> [--item X]...   Add a checklist (reuses one with
                                 the same name) with the items given
  add-item  <card> <text> [--checklist C] Add an item to a checklist (the
                                 card's only one, or a new "Checklist")
  label   <card> <label> [--color C]      Add a label; with --color, creates
                                 it on the board when it does not exist
  unlabel <card> <label>         Remove a label
  due     <card> <date|none> [--done | --undone]
                                 Set the due date (YYYY-MM-DD [HH:MM], local
                                 time) or clear it; --done/--undone alone
                                 only mark it complete or not
  complete   <card>              Mark the card complete (with or without
  incomplete <card>              a due date), or not complete
  assign   <card> <member|me>    Add a member to the card
  unassign <card> <member|me>    Remove a member
  attach  <card> <file|url>... [--name N]
                                 Upload files (screenshots, logs) or attach links

  board [B]                      Open the interactive board in this terminal
                                 (for people: arrows, Enter, ? for the keys)
  login [--reset]                Set up credentials interactively
  config                         Show where credentials are read from

<card> is a card shortLink, id or URL. <list>, <item>, <label>, <member>
and C are a name (or part of it, case-insensitive) or id; a label can
also be its color, a member is a username or full name. B is a board id,
shortLink, URL or name; it defaults to TRELLO_BOARD. --json prints the
raw data instead of text.`;

const FLAGS = new Set(["json", "help", "all", "reset", "done", "undone"]);
const REPEATED = new Set(["item"]);

function parseArgs(argv) {
  const args = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const name = a.slice(2);
      const next = argv[i + 1];
      if (FLAGS.has(name)) opts[name] = true;
      else if (next === undefined) throw new TrelloError(`--${name} needs a value`);
      else if (REPEATED.has(name)) { (opts[name] ??= []).push(next); i++; }
      else { opts[name] = next; i++; }
    } else {
      args.push(a);
    }
  }
  return { args, opts };
}

function print(json, data, text) {
  if (json) console.log(JSON.stringify(data, null, 2));
  else console.log(text());
}

async function main() {
  const { args, opts } = parseArgs(process.argv.slice(2));
  const [command, ...rest] = args;

  if (!command || command === "help" || opts.help) {
    console.log(HELP);
    return;
  }

  const config = loadConfig();

  if (command === "login") {
    await login(config, opts);
    return;
  }

  // The interactive board (src/board-pane.js) in this terminal. It asks for
  // the credentials itself when they are missing.
  if (command === "board") {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      throw new TrelloError("trello board is interactive and needs a terminal. Agents and scripts: use trello cards / trello card.");
    }
    const ref = rest.join(" ") || opts.board;
    const pane = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "board-pane.js");
    const r = spawnSync(process.execPath, [pane], {
      stdio: "inherit",
      env: ref ? { ...process.env, TRELLO_BOARD: ref } : process.env,
    });
    process.exitCode = r.status ?? 1;
    return;
  }

  if (command === "config") {
    print(opts.json, {
      files: config.files,
      has_api_key: Boolean(config.apiKey),
      has_token: Boolean(config.token),
      default_board: config.defaultBoard ?? null,
    }, () => [
      "Config files (first match wins, after the environment):",
      ...config.files.map((f) => "  " + f),
      `API key: ${config.apiKey ? "set" : "missing"}`,
      `Token:   ${config.token ? "set" : "missing"}`,
      `Default board: ${config.defaultBoard ?? "(none)"}`,
    ].join("\n"));
    return;
  }

  if (!config.apiKey || !config.token) {
    console.error(missingCredentialsMessage(config.files));
    process.exitCode = 2;
    return;
  }

  const trello = new Trello(config);
  const board = () => trello.resolveBoard(opts.board ?? config.defaultBoard);

  switch (command) {
    case "boards": {
      const boards = await trello.boards();
      print(opts.json, boards, () => boards.map((b) => `${b.shortLink}  ${b.name}`).join("\n") || "(no boards)");
      break;
    }

    case "lists": {
      const b = await board();
      const lists = await trello.lists(b.id);
      print(opts.json, lists, () => [`# ${b.name}`, ...lists.map((l) => `${l.id}  ${l.name}`)].join("\n"));
      break;
    }

    case "cards": {
      const b = await board();
      const [lists, cards] = await Promise.all([trello.lists(b.id), trello.cards(b.id)]);
      let shown = lists;
      if (opts.list) {
        const l = findList(lists, opts.list);
        if (!l) throw new TrelloError(`List not found: ${opts.list}`);
        shown = [l];
      }
      const byList = shown.map((l) => ({
        ...l,
        cards: cards.filter((c) => c.idList === l.id).sort((x, y) => x.pos - y.pos),
      }));
      print(opts.json, { board: b, lists: byList }, () => {
        const out = [`# ${b.name}  (${b.url})`];
        for (const l of byList) {
          out.push("", `## ${l.name} (${l.cards.length})`);
          for (const c of l.cards) out.push(formatCardLine(c));
        }
        return out.join("\n");
      });
      break;
    }

    case "card": {
      if (!rest[0]) throw new TrelloError("Usage: trello card <card>");
      const c = await trello.card(cardRef(rest[0]));
      print(opts.json, c, () => formatCard(c));
      break;
    }

    case "attachments": {
      if (!rest[0]) throw new TrelloError("Usage: trello attachments <card> [--dir D] [--all]");
      const ref = cardRef(rest[0]);
      const c = await trello.card(ref);
      const dir = opts.dir ?? join(homedir(), ".cache", "herdr-trello", c.shortLink);
      mkdirSync(dir, { recursive: true });
      const out = [];
      for (const a of await trello.attachments(c.id)) {
        const isImage = /^image\//.test(a.mimeType ?? "") || /\.(png|jpe?g|gif|webp|bmp)$/i.test(a.name);
        if (!a.isUpload) { out.push({ name: a.name, url: a.url, link: true }); continue; }
        if (!isImage && !opts.all) { out.push({ name: a.name, url: a.url, skipped: true }); continue; }
        const file = join(dir, `${a.id.slice(-6)}-${a.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")}`);
        if (!existsSync(file)) writeFileSync(file, await trello.download(a.url));
        out.push({ name: a.name, path: file, image: isImage });
      }
      print(opts.json, out, () => [
        `# ${c.name}`,
        ...out.map((a) => a.path ? `${a.image ? "image" : "file "}  ${a.path}`
          : a.link ? `link   ${a.url}  (${a.name})`
          : `skip   ${a.name}  (not an image; --all downloads it)`),
      ].join("\n") || "(no attachments)");
      break;
    }

    case "search": {
      const query = rest.join(" ");
      if (!query) throw new TrelloError("Usage: trello search <text>");
      const b = opts.board ? await board() : null;
      const r = await trello.search(query, { boardId: b?.id });
      print(opts.json, r.cards, () => r.cards.map((c) =>
        `${c.shortLink}  ${c.name}  [${c.board?.name ?? "?"} / ${c.list?.name ?? "?"}]${formatDue(c)}`,
      ).join("\n") || "(no cards)");
      break;
    }

    case "comment": {
      const [ref, ...words] = rest;
      const text = textArg(words, opts);
      if (!ref || !text) throw new TrelloError("Usage: trello comment <card> <text | --file F>");
      const r = await trello.comment(cardRef(ref), text);
      print(opts.json, r, () => `Comment added [${r.id}].`);
      break;
    }

    case "edit-comment":
    case "delete-comment": {
      const [ref, commentRef, ...words] = rest;
      const editing = command === "edit-comment";
      const text = editing ? textArg(words, opts) : "";
      if (!ref || !commentRef || (editing && !text)) {
        throw new TrelloError(editing
          ? "Usage: trello edit-comment <card> <comment-id|last> <text | --file F>"
          : "Usage: trello delete-comment <card> <comment-id|last>");
      }
      const c = await trello.card(cardRef(ref));
      const comments = (c.actions ?? []).filter((a) => a.type === "commentCard");
      let a;
      if (commentRef.toLowerCase() === "last") {
        // Trello only lets you change your own comments: "last" is your newest one.
        const me = await trello.me();
        a = comments.find((x) => x.idMemberCreator === me.id);
        if (!a) throw new TrelloError(`You have no comments on "${c.name}".`);
      } else {
        a = comments.find((x) => x.id === commentRef);
        if (!a) throw new TrelloError(`Comment not found on "${c.name}": ${commentRef} (\`trello card ${c.shortLink}\` shows the ids)`);
      }
      if (editing) {
        const r = await trello.editComment(c.id, a.id, text);
        print(opts.json, r, () => `Comment edited [${a.id}] on "${c.name}".`);
      } else {
        await trello.deleteComment(c.id, a.id);
        print(opts.json, { deleted: a.id }, () => `Comment deleted [${a.id}] from "${c.name}".`);
      }
      break;
    }

    case "move": {
      const [ref, ...listWords] = rest;
      if (!ref || !listWords.length) throw new TrelloError("Usage: trello move <card> <list>");
      const c = await trello.card(cardRef(ref));
      const lists = await trello.lists(c.idBoard);
      const l = findList(lists, listWords.join(" "));
      if (!l) throw new TrelloError(`List not found: ${listWords.join(" ")}`);
      const r = await trello.moveCard(c.id, l.id);
      print(opts.json, r, () => `Moved "${c.name}" to "${l.name}".`);
      break;
    }

    case "create": {
      const [listRef, ...nameWords] = rest;
      if (!listRef || !nameWords.length) throw new TrelloError("Usage: trello create <list> <name>");
      const b = await board();
      const l = findList(await trello.lists(b.id), listRef);
      if (!l) throw new TrelloError(`List not found: ${listRef}`);
      const c = await trello.createCard(l.id, nameWords.join(" "), opts.desc);
      print(opts.json, c, () => `Created ${c.shortLink} "${c.name}" in "${l.name}": ${c.url}`);
      break;
    }

    case "labels": {
      const b = await board();
      const labels = await trello.boardLabels(b.id);
      print(opts.json, labels, () => [`# ${b.name}`, ...labels.map((l) => `${l.id}  ${l.color ?? "(no color)"}  ${l.name || ""}`)].join("\n"));
      break;
    }

    case "members": {
      const b = await board();
      const members = await trello.boardMembers(b.id);
      print(opts.json, members, () => [`# ${b.name}`, ...members.map((m) => `${m.id}  @${m.username}  ${m.fullName}`)].join("\n"));
      break;
    }

    case "edit": {
      const [ref] = rest;
      if (!ref) throw new TrelloError("Usage: trello edit <card> [--name N] [--desc D | --desc-file F]");
      if (opts.desc !== undefined && opts["desc-file"] !== undefined) throw new TrelloError("Give --desc or --desc-file, not both.");
      const fields = {};
      if (opts.name !== undefined) {
        if (!opts.name.trim()) throw new TrelloError("The card name cannot be empty.");
        fields.name = opts.name;
      }
      if (opts.desc !== undefined) fields.desc = opts.desc;
      if (opts["desc-file"] !== undefined) {
        const f = opts["desc-file"];
        fields.desc = readFileSync(f === "-" ? 0 : f, "utf8");
      }
      if (!Object.keys(fields).length) throw new TrelloError("Nothing to change: give --name, --desc or --desc-file.");
      const c = await trello.updateCard(cardRef(ref), fields);
      print(opts.json, c, () => `Updated ${Object.keys(fields).join(" and ")} of ${c.shortLink} "${c.name}".`);
      break;
    }

    case "check":
    case "uncheck": {
      const [ref, ...words] = rest;
      if (!ref || !words.length) throw new TrelloError(`Usage: trello ${command} <card> <item> [--checklist C]`);
      const c = await trello.card(cardRef(ref));
      const checklists = opts.checklist ? [findOne(c.checklists ?? [], opts.checklist, "Checklist")] : c.checklists ?? [];
      const items = checklists.flatMap((cl) => cl.checkItems.map((i) => ({ ...i, checklist: cl.name })));
      if (!items.length) throw new TrelloError(`"${c.name}" has no checklist items.`);
      const item = findOne(items, words.join(" "), "Checklist item");
      const done = command === "check";
      const r = await trello.setCheckItem(c.id, item.id, done);
      print(opts.json, r, () => `[${done ? "x" : " "}] ${item.name}  (${item.checklist}, "${c.name}")`);
      break;
    }

    case "checklist": {
      const [ref, ...words] = rest;
      const name = words.join(" ");
      if (!ref || !name) throw new TrelloError("Usage: trello checklist <card> <name> [--item X]...");
      const c = await trello.card(cardRef(ref));
      const existing = (c.checklists ?? []).find((cl) => cl.name.toLowerCase() === name.toLowerCase());
      const cl = existing ?? await trello.addChecklist(c.id, name);
      const added = [];
      for (const text of opts.item ?? []) added.push(await trello.addCheckItem(cl.id, text));
      print(opts.json, { checklist: cl, added }, () => [
        `${existing ? "Using" : "Created"} checklist "${cl.name}" on "${c.name}".`,
        ...added.map((i) => `- [ ] ${i.name}`),
      ].join("\n"));
      break;
    }

    case "add-item": {
      const [ref, ...words] = rest;
      const text = words.join(" ");
      if (!ref || !text) throw new TrelloError("Usage: trello add-item <card> <text> [--checklist C]");
      const c = await trello.card(cardRef(ref));
      const checklists = c.checklists ?? [];
      let cl;
      if (opts.checklist) cl = findOne(checklists, opts.checklist, "Checklist");
      else if (checklists.length === 1) cl = checklists[0];
      else if (!checklists.length) cl = await trello.addChecklist(c.id, "Checklist");
      else throw new TrelloError(`"${c.name}" has ${checklists.length} checklists; pick one with --checklist:\n${checklists.map((x) => "  " + x.name).join("\n")}`);
      const item = await trello.addCheckItem(cl.id, text);
      print(opts.json, item, () => `- [ ] ${item.name}  (added to "${cl.name}" on "${c.name}")`);
      break;
    }

    case "label":
    case "unlabel": {
      const [ref, ...words] = rest;
      const wanted = words.join(" ");
      if (!ref || !wanted) throw new TrelloError(`Usage: trello ${command} <card> <label>`);
      const c = await trello.card(cardRef(ref));
      const labelName = (l) => l.name || l.color;
      if (command === "unlabel") {
        const l = findOne(c.labels ?? [], wanted, "Label on the card", labelName);
        await trello.removeLabel(c.id, l.id);
        print(opts.json, l, () => `Removed label "${labelName(l)}" from "${c.name}".`);
        break;
      }
      const boardLabels = await trello.boardLabels(c.idBoard);
      let l;
      try {
        l = findOne(boardLabels, wanted, "Label", labelName);
      } catch (e) {
        if (!opts.color || !/not found/.test(e.message)) throw e;
        l = await trello.createLabel(c.idBoard, wanted, opts.color);
      }
      if ((c.idLabels ?? []).includes(l.id)) {
        print(opts.json, l, () => `"${c.name}" already has label "${labelName(l)}".`);
        break;
      }
      await trello.addLabel(c.id, l.id);
      print(opts.json, l, () => `Added label "${labelName(l)}" to "${c.name}".`);
      break;
    }

    case "due": {
      const [ref, ...words] = rest;
      if (!ref || (!words.length && !opts.done && !opts.undone)) {
        throw new TrelloError("Usage: trello due <card> <YYYY-MM-DD [HH:MM]|none> [--done | --undone]");
      }
      if (opts.done && opts.undone) throw new TrelloError("Give --done or --undone, not both.");
      const fields = {};
      if (words.length) fields.due = parseDue(words.join(" "));
      if (opts.done) fields.dueComplete = true;
      if (opts.undone) fields.dueComplete = false;
      const c = await trello.updateCard(cardRef(ref), fields);
      print(opts.json, c, () => c.due
        ? `Due ${localDateTime(c.due)}${c.dueComplete ? " (done)" : ""}: "${c.name}".`
        : `No due date${c.dueComplete ? ", complete" : ""}: "${c.name}".`);
      break;
    }

    // Trello keeps "complete" in dueComplete, which works without a due date.
    case "complete":
    case "incomplete": {
      const [ref] = rest;
      if (!ref) throw new TrelloError(`Usage: trello ${command} <card>`);
      const c = await trello.updateCard(cardRef(ref), { dueComplete: command === "complete" });
      print(opts.json, c, () => `Marked ${c.dueComplete ? "complete" : "not complete"}: "${c.name}".`);
      break;
    }

    case "assign":
    case "unassign": {
      const [ref, ...words] = rest;
      const wanted = words.join(" ").replace(/^@/, "");
      if (!ref || !wanted) throw new TrelloError(`Usage: trello ${command} <card> <member|me>`);
      const c = await trello.card(cardRef(ref));
      let m;
      if (wanted.toLowerCase() === "me") m = await trello.me();
      else {
        const pool = command === "assign" ? await trello.boardMembers(c.idBoard) : c.members ?? [];
        m = pool.find((x) => x.username.toLowerCase() === wanted.toLowerCase())
          ?? findOne(pool, wanted, command === "assign" ? "Board member" : "Member on the card", (x) => x.fullName);
      }
      const on = (c.idMembers ?? []).includes(m.id);
      if (command === "assign" && on) { print(opts.json, m, () => `@${m.username} is already on "${c.name}".`); break; }
      if (command === "unassign" && !on) { print(opts.json, m, () => `@${m.username} is not on "${c.name}".`); break; }
      if (command === "assign") await trello.addMember(c.id, m.id);
      else await trello.removeMember(c.id, m.id);
      print(opts.json, m, () => `${command === "assign" ? "Added" : "Removed"} @${m.username} ${command === "assign" ? "to" : "from"} "${c.name}".`);
      break;
    }

    case "attach": {
      const [ref, ...targets] = rest;
      if (!ref || !targets.length) throw new TrelloError("Usage: trello attach <card> <file|url>... [--name N]");
      if (opts.name && targets.length > 1) throw new TrelloError("--name only works with a single file or URL.");
      for (const t of targets) {
        if (!/^https?:\/\//i.test(t) && !(existsSync(t) && statSync(t).isFile())) throw new TrelloError(`File not found: ${t}`);
      }
      const c = await trello.card(cardRef(ref));
      const out = [];
      for (const t of targets) {
        out.push(/^https?:\/\//i.test(t) ? await trello.attachUrl(c.id, t, opts.name) : await trello.attachFile(c.id, t, opts.name));
      }
      print(opts.json, out, () => [`Attached to "${c.name}":`, ...out.map((a) => `- ${a.name}`)].join("\n"));
      break;
    }

    default:
      throw new TrelloError(`Unknown command: ${command}\n\n${HELP}`);
  }
}

// Text from the arguments or from --file (a path, or - for stdin), not both.
function textArg(words, opts) {
  if (opts.file !== undefined && words.length) throw new TrelloError("Give the text or --file, not both.");
  if (opts.file !== undefined) return readFileSync(opts.file === "-" ? 0 : opts.file, "utf8").trim();
  return words.join(" ");
}

async function login(config, opts) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    let apiKey = config.apiKey;
    if (!apiKey || opts.reset) {
      console.log([
        "1. Open https://trello.com/power-ups/admin (signed in to Trello).",
        '   No Power-Up yet? Click "New", name it (e.g. Herdr), pick your Workspace,',
        '   leave "Iframe connector URL" empty, fill in your email and click "Create".',
        '2. In the Power-Up, open the "API key" tab and click "Generate a new API key".',
        "   Copy the API key. The secret on that page is not needed: keep it private.",
      ].join("\n"));
      apiKey = (await rl.question("API key: ")).trim();
      if (!isApiKey(apiKey)) throw new TrelloError("That is not an API key (32 hex characters).");
    }
    console.log("\n3. Open this URL, click \"Allow\" and paste the token Trello shows:\n" + authorizeUrl(apiKey) + "\n");
    const token = (await rl.question("Token: ")).trim();
    const me = await new Trello({ apiKey, token }).me();
    const file = saveConfig({ TRELLO_API_KEY: apiKey, TRELLO_TOKEN: token });
    console.log(`Logged in as ${me.fullName} (@${me.username}). Saved to ${file}`);
  } finally {
    rl.close();
  }
}

main().catch((e) => {
  console.error(e instanceof TrelloError ? e.message : e.stack ?? String(e));
  process.exitCode = 1;
});
