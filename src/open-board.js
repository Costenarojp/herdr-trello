// Action "open-board": opens the board pane. Bind it to a key as the plugin
// action trello.open-board (see the README).
import { spawnSync } from "node:child_process";

const herdr = process.env.HERDR_BIN_PATH ?? "herdr";
const r = spawnSync(herdr, ["plugin", "pane", "open", "--plugin", "trello", "--entrypoint", "board"], {
  stdio: "inherit",
});
process.exitCode = r.status ?? 1;
