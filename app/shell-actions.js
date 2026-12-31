// Small desktop actions that the tray menu and the Settings window both offer.
import { clipboard, shell } from "electron";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { DEFAULT_PORT } from "haven-proxy/server";
import { opencodeConfigPath } from "haven-proxy/config";
import { logPath } from "haven-proxy/daemon";
import { log } from "./log.js";
import { localURL } from "./tray-view.js";

// For tools that only take a base URL (Cline, Aider, Continue, …).
export function copyLocalURL() {
  clipboard.writeText(localURL(DEFAULT_PORT));
}

// shell.openPath resolves to an error text, or "" on success.
export function openLogs() {
  log(); // creates the file, so there is something to open on a fresh install
  return shell.openPath(logPath());
}

export function openOpencodeConfig() {
  const path = opencodeConfigPath();
  // Before the first registration the file does not exist yet: show its folder.
  return shell.openPath(existsSync(path) ? path : dirname(path));
}
