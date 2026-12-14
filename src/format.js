// Plain-text rendering of Trello objects, shared by the CLI and the pane.

// Local "YYYY-MM-DD HH:MM", the format `trello due` takes.
export function localDateTime(iso) {
  return new Date(iso).toLocaleString("sv").slice(0, 16);
}

// A card is complete when dueComplete is set, with or without a due date.
export function formatDue(card) {
  if (!card.due) return card.dueComplete ? "  (complete)" : "";
  const date = localDateTime(card.due).slice(0, 10);
  return card.dueComplete ? `  (due ${date}, done)` : `  (due ${date})`;
}

function labels(card) {
  const names = (card.labels ?? []).map((l) => l.name || l.color).filter(Boolean);
  return names.length ? `  {${names.join(", ")}}` : "";
}

function members(card) {
  const names = (card.members ?? []).map((m) => "@" + m.username);
  return names.length ? `  ${names.join(" ")}` : "";
}

export function formatCardLine(card) {
  return `- ${card.shortLink}  ${card.name.replace(/\s+/g, " ").trim()}${labels(card)}${members(card)}${formatDue(card)}`;
}

export function formatCard(card) {
  const out = [
    `# ${card.name}`,
    `${card.url}`,
    `Board: ${card.board?.name ?? card.idBoard}   List: ${card.list?.name ?? card.idList}`,
  ];
  if (card.labels?.length) out.push(`Labels: ${card.labels.map((l) => l.name || l.color).join(", ")}`);
  if (card.members?.length) out.push(`Members: ${card.members.map((m) => `${m.fullName} (@${m.username})`).join(", ")}`);
  if (card.due) out.push(`Due: ${localDateTime(card.due)}${card.dueComplete ? " (done)" : ""}`);
  else if (card.dueComplete) out.push("Complete");

  out.push("", "## Description", card.desc?.trim() || "(empty)");

  for (const cl of card.checklists ?? []) {
    const done = cl.checkItems.filter((i) => i.state === "complete").length;
    out.push("", `## Checklist: ${cl.name} (${done}/${cl.checkItems.length})`);
    for (const item of [...cl.checkItems].sort((a, b) => a.pos - b.pos)) {
      out.push(`- [${item.state === "complete" ? "x" : " "}] ${item.name}`);
    }
  }

  if (card.attachments?.length) {
    out.push("", "## Attachments", `(images need auth to open: \`trello attachments ${card.shortLink}\` downloads them and prints local paths)`);
    for (const a of card.attachments) out.push(`- ${a.name}`);
  }

  const comments = (card.actions ?? []).filter((a) => a.type === "commentCard");
  if (comments.length) {
    out.push("", `## Comments (${comments.length}, newest first)`);
    for (const a of comments) {
      const who = a.memberCreator?.fullName ?? "?";
      const edited = a.data.dateLastEdited ? ", edited" : "";
      out.push("", `**${who}**, ${localDateTime(a.date)}${edited}  [${a.id}]:`, a.data.text);
    }
  }
  return out.join("\n");
}
