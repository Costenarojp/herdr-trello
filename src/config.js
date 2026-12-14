// Credentials and defaults.
//
// Looked up in this order, first hit wins per key:
//   1. process environment (TRELLO_API_KEY, TRELLO_TOKEN, TRELLO_BOARD)
//   2. <plugin config dir>/.env, the dir herdr gives the plugin
//      (HERDR_PLUGIN_CONFIG_DIR inside plugin commands, `herdr plugin
//      config-dir trello` from anywhere else, e.g. an agent's shell)
//   3. ~/.config/herdr-trello/.env (works without herdr)
//
// Never kept in the plugin root: herdr manages that checkout.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join, dirname } from "node:path";

const PLUGIN_ID = "trello";
const KEYS = ["TRELLO_API_KEY", "TRELLO_TOKEN", "TRELLO_BOARD"];

function parseEnvFile(path) {
  const out = {};
  if (!existsSync(path)) return out;
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

function herdrConfigDir() {
  if (process.env.HERDR_PLUGIN_CONFIG_DIR) return process.env.HERDR_PLUGIN_CONFIG_DIR;
  const herdr = process.env.HERDR_BIN_PATH ?? "herdr";
  try {
    const r = spawnSync(herdr, ["plugin", "config-dir", PLUGIN_ID], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    });
    const dir = r.status === 0 ? r.stdout.trim() : "";
    return dir || null;
  } catch {
    return null;
  }
}

export function configFiles() {
  const files = [];
  const dir = herdrConfigDir();
  if (dir) files.push(join(dir, ".env"));
  files.push(join(homedir(), ".config", "herdr-trello", ".env"));
  return files;
}

export function loadConfig() {
  const config = {};
  const files = configFiles();
  for (const key of KEYS) {
    if (process.env[key]) {
      config[key] = process.env[key];
      continue;
    }
    for (const file of files) {
      const values = parseEnvFile(file);
      if (values[key]) {
        config[key] = values[key];
        break;
      }
    }
  }
  return {
    apiKey: config.TRELLO_API_KEY,
    token: config.TRELLO_TOKEN,
    defaultBoard: config.TRELLO_BOARD,
    files,
  };
}

// Writes the given keys into the first config file (the herdr plugin config
// dir when herdr is around), keeping the other lines of the file.
export function saveConfig(values) {
  const file = configFiles()[0];
  mkdirSync(dirname(file), { recursive: true });
  const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/) : [];
  const pending = { ...values };
  const updated = lines.map((line) => {
    const key = line.split("=")[0].trim();
    if (key in pending) {
      const v = pending[key];
      delete pending[key];
      return `${key}=${v}`;
    }
    return line;
  });
  while (updated.length && updated[updated.length - 1] === "") updated.pop();
  for (const [k, v] of Object.entries(pending)) updated.push(`${k}=${v}`);
  writeFileSync(file, updated.join("\n") + "\n", { mode: 0o600 });
  return file;
}

export const isApiKey = (s) => /^[0-9a-f]{32}$/i.test(s);

export function authorizeUrl(apiKey) {
  const u = new URL("https://trello.com/1/authorize");
  u.searchParams.set("expiration", "never");
  u.searchParams.set("name", "herdr Trello");
  u.searchParams.set("scope", "read,write");
  u.searchParams.set("response_type", "token");
  u.searchParams.set("key", apiKey);
  return u.toString();
}

export function missingCredentialsMessage(files) {
  return [
    "Trello credentials not found.",
    "",
    "Easiest: run `trello login` in your own terminal, or click Account on the",
    "Trello board in Herdr. Both explain where the API key and token come from.",
    "Agents: ask the person to do this; never ask for the key or token in the chat.",
    "",
    "Or create a .env with:",
    "  TRELLO_API_KEY=...   (https://trello.com/power-ups/admin -> API key)",
    "  TRELLO_TOKEN=...     (the token link next to the API key)",
    "  TRELLO_BOARD=...     (optional: default board id, shortLink or name)",
    "in one of:",
    ...files.map((f) => "  " + f),
  ].join("\n");
}
