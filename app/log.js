// The app's log file: the same file and rotation policy as the CLI daemon.
import { createWriteStream, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { logPath } from "haven-proxy/daemon";

const MAX_LOG_BYTES = 5 * 1024 * 1024;

let stream = null;
let sink = null; // { info, warn, error } writers over the stream

// Opens a fresh stream, and rotates first when the file is too large. The proxy
// calls this on each start, so a long-running app still rotates.
export function openLog() {
  const file = logPath();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try {
    if (statSync(file).size > MAX_LOG_BYTES) renameSync(file, file + ".old");
  } catch {} // no log yet
  stream?.end();
  stream = createWriteStream(file, { flags: "a" });
  const write = (level) => (msg) => stream.write(`${new Date().toISOString()} ${level} ${msg}\n`);
  sink = { info: write("INFO"), warn: write("WARN"), error: write("ERROR") };
  return sink;
}

// Something can log before the proxy ever starts (a second-instance ping, the
// OpenCode sync), so open the file on demand.
export const log = () => sink ?? openLog();

export function closeLog() {
  stream?.end();
}
