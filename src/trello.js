// Minimal Trello REST client (https://developer.atlassian.com/cloud/trello/rest/).
// Uses the global fetch of Node 18+, no dependencies.

import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";

// TRELLO_API_BASE points the client at a fake API in tests.
const BASE = process.env.TRELLO_API_BASE ?? "https://api.trello.com/1";

const MIME = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".bmp": "image/bmp", ".svg": "image/svg+xml", ".pdf": "application/pdf",
  ".txt": "text/plain", ".md": "text/markdown", ".log": "text/plain", ".json": "application/json",
  ".html": "text/html", ".csv": "text/csv", ".zip": "application/zip",
};

export class TrelloError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export class Trello {
  constructor({ apiKey, token }) {
    this.apiKey = apiKey;
    this.token = token;
  }

  async request(method, path, params = {}, body) {
    const url = new URL(BASE + path);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    url.searchParams.set("key", this.apiKey);
    url.searchParams.set("token", this.token);

    const res = await fetch(url, { method, body, headers: { Accept: "application/json" } });
    const text = await res.text();
    if (!res.ok) {
      // Trello answers plain text errors ("invalid token", "board not found").
      // Some errors echo the request URL, credentials included: mask them.
      const message = (text.trim() || res.statusText)
        .replaceAll(this.apiKey, "***").replaceAll(this.token, "***")
        .replace(/([?&](?:key|token)=)[^&\s"]+/g, "$1***");
      throw new TrelloError(`Trello ${res.status}: ${message}`, res.status);
    }
    return text ? JSON.parse(text) : null;
  }

  get(path, params) { return this.request("GET", path, params); }
  post(path, params) { return this.request("POST", path, params); }
  put(path, params) { return this.request("PUT", path, params); }
  del(path, params) { return this.request("DELETE", path, params); }

  boards() {
    return this.get("/members/me/boards", { filter: "open", fields: "name,shortLink,url,desc" });
  }

  // Accepts a board id, its shortLink, its URL or (case-insensitive) its name.
  async resolveBoard(ref) {
    if (!ref) throw new TrelloError("No board given and TRELLO_BOARD is not set");
    const fromUrl = /trello\.com\/b\/([A-Za-z0-9]+)/.exec(ref);
    const key = fromUrl ? fromUrl[1] : ref;
    if (/^[0-9a-f]{24}$/i.test(key) || /^[A-Za-z0-9]{8}$/.test(key)) {
      try {
        return await this.get(`/boards/${key}`, { fields: "name,shortLink,url,desc" });
      } catch (e) {
        if (e.status !== 404 && e.status !== 400) throw e;
      }
    }
    const boards = await this.boards();
    const wanted = ref.toLowerCase();
    const match = boards.find((b) => b.name.toLowerCase() === wanted)
      ?? boards.find((b) => b.name.toLowerCase().includes(wanted));
    if (!match) throw new TrelloError(`Board not found: ${ref}`, 404);
    return match;
  }

  lists(boardId) {
    return this.get(`/boards/${boardId}/lists`, { filter: "open", fields: "name,pos" });
  }

  cards(boardId) {
    return this.get(`/boards/${boardId}/cards`, {
      filter: "open",
      fields: "name,idList,idBoard,due,dueComplete,labels,idLabels,idMembers,shortLink,url,pos,dateLastActivity,badges",
      members: true,
      member_fields: "fullName,username",
    });
  }

  card(cardRef) {
    return this.get(`/cards/${cardRef}`, {
      fields: "name,desc,idList,idBoard,due,dueComplete,labels,idLabels,idMembers,shortLink,url,dateLastActivity",
      list: true,
      list_fields: "name",
      board: true,
      board_fields: "name,shortLink",
      members: true,
      member_fields: "fullName,username",
      checklists: "all",
      checklist_fields: "name",
      actions: "commentCard",
      actions_limit: 50,
      attachments: true,
      attachment_fields: "name,url",
    });
  }

  search(query, { boardId, limit = 20 } = {}) {
    return this.get("/search", {
      query,
      modelTypes: "cards",
      idBoards: boardId,
      cards_limit: limit,
      card_fields: "name,idList,idBoard,shortLink,url,due,labels",
      card_board: true,
      card_list: true,
    });
  }

  comment(cardRef, text) {
    return this.post(`/cards/${cardRef}/actions/comments`, { text });
  }

  editComment(cardId, actionId, text) {
    return this.put(`/cards/${cardId}/actions/${actionId}/comments`, { text });
  }

  deleteComment(cardId, actionId) {
    return this.del(`/cards/${cardId}/actions/${actionId}/comments`);
  }

  moveCard(cardRef, listId) {
    return this.put(`/cards/${cardRef}`, { idList: listId });
  }

  createCard(listId, name, desc) {
    return this.post("/cards", { idList: listId, name, desc, pos: "bottom" });
  }

  updateCard(cardRef, fields) {
    return this.put(`/cards/${cardRef}`, fields);
  }

  setCheckItem(cardId, checkItemId, complete) {
    return this.put(`/cards/${cardId}/checkItem/${checkItemId}`, {
      state: complete ? "complete" : "incomplete",
    });
  }

  addChecklist(cardId, name) {
    return this.post("/checklists", { idCard: cardId, name });
  }

  addCheckItem(checklistId, name) {
    return this.post(`/checklists/${checklistId}/checkItems`, { name, pos: "bottom" });
  }

  boardLabels(boardId) {
    return this.get(`/boards/${boardId}/labels`, { fields: "name,color", limit: 1000 });
  }

  createLabel(boardId, name, color) {
    return this.post("/labels", { idBoard: boardId, name, color });
  }

  addLabel(cardId, labelId) {
    return this.post(`/cards/${cardId}/idLabels`, { value: labelId });
  }

  removeLabel(cardId, labelId) {
    return this.del(`/cards/${cardId}/idLabels/${labelId}`);
  }

  boardMembers(boardId) {
    return this.get(`/boards/${boardId}/members`, { fields: "fullName,username" });
  }

  addMember(cardId, memberId) {
    return this.post(`/cards/${cardId}/idMembers`, { value: memberId });
  }

  removeMember(cardId, memberId) {
    return this.del(`/cards/${cardId}/idMembers/${memberId}`);
  }

  // Uploads a local file (multipart), so Trello keeps a copy and previews images.
  attachFile(cardId, path, name) {
    const fileName = name ?? basename(path);
    const type = MIME[extname(path).toLowerCase()] ?? "application/octet-stream";
    const form = new FormData();
    form.append("file", new Blob([readFileSync(path)], { type }), fileName);
    form.append("name", fileName);
    form.append("mimeType", type);
    return this.request("POST", `/cards/${cardId}/attachments`, {}, form);
  }

  attachUrl(cardId, url, name) {
    return this.post(`/cards/${cardId}/attachments`, { url, name });
  }

  attachments(cardRef) {
    return this.get(`/cards/${cardRef}/attachments`, { fields: "name,url,mimeType,isUpload,bytes,date" });
  }

  // Uploaded files only download with the OAuth header (the plain URL answers 401).
  async download(url) {
    const res = await fetch(url, {
      headers: { Authorization: `OAuth oauth_consumer_key="${this.apiKey}", oauth_token="${this.token}"` },
    });
    if (!res.ok) throw new TrelloError(`Download failed (${res.status}): ${url}`, res.status);
    return Buffer.from(await res.arrayBuffer());
  }

  me() {
    return this.get("/members/me", { fields: "fullName,username" });
  }
}

// Card short reference: shortLink, id, or a card URL.
export function cardRef(ref) {
  const m = /trello\.com\/c\/([A-Za-z0-9]+)/.exec(ref);
  const key = m ? m[1] : ref;
  if (!/^[A-Za-z0-9]+$/.test(key)) throw new TrelloError(`Not a card shortLink, id or URL: ${ref}`);
  return key;
}

// Due date for PUT /cards: "YYYY-MM-DD [HH:MM]" in local time, or none to
// clear it. A date alone is noon local time, so it stays on the same day in
// every time zone near the user's.
export function parseDue(text) {
  const t = text.trim();
  if (/^(none|clear|null|-)$/i.test(t)) return "null";
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?$/.exec(t);
  if (!m) throw new TrelloError(`Bad date: ${t} (use YYYY-MM-DD or "YYYY-MM-DD HH:MM", or none)`);
  const [, y, mo, d, h = "12", mi = "00"] = m;
  const date = new Date(+y, +mo - 1, +d, +h, +mi);
  if (date.getMonth() !== +mo - 1 || date.getDate() !== +d || +h > 23 || +mi > 59) throw new TrelloError(`Bad date: ${t}`);
  return date.toISOString();
}

// Finds one item by id, exact name or part of the name (case-insensitive).
// Throws, listing the candidates, when nothing or more than one item matches.
export function findOne(items, ref, what, nameOf = (x) => x.name) {
  const byId = items.find((x) => x.id === ref);
  if (byId) return byId;
  const wanted = ref.toLowerCase();
  const name = (x) => (nameOf(x) ?? "").toLowerCase();
  const exact = items.filter((x) => name(x) === wanted);
  const matches = exact.length ? exact : items.filter((x) => name(x).includes(wanted));
  if (matches.length === 1) return matches[0];
  const show = (xs) => xs.map((x) => `  ${nameOf(x) || "(no name)"}  ${x.id}`).join("\n") || "  (none)";
  if (!matches.length) throw new TrelloError(`${what} not found: ${ref}\nAvailable:\n${show(items)}`);
  throw new TrelloError(`"${ref}" matches more than one ${what.toLowerCase()}:\n${show(matches)}\nGive more of the name or the id.`);
}

export function findList(lists, ref) {
  const wanted = ref.toLowerCase();
  return lists.find((l) => l.id === ref)
    ?? lists.find((l) => l.name.toLowerCase() === wanted)
    ?? lists.find((l) => l.name.toLowerCase().includes(wanted));
}
