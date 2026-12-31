// Desktop notifications. Only a meaningful event uses one: the app going to
// the background after the first run.
import { Notification } from "electron";
import { log } from "./log.js";

// Strong refs until close/failed — a GC'd Notification closes its Windows toast.
const live = new Set();

// Logs the lifecycle (show/close/failed), so a toast that Windows dismisses
// early leaves a trace in the log file instead of just flashing by.
function notify(title, body) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body });
  live.add(n);
  n.on("show", () => log().info(`notification shown: ${title}`));
  n.on("close", () => {
    log().info(`notification closed: ${title}`);
    live.delete(n);
  });
  n.on("failed", (_event, error) => {
    log().warn(`notification failed: ${title} — ${error}`);
    live.delete(n);
  });
  n.show();
}

export function notifyRunning() {
  notify(
    "Haven Proxy is running",
    "It stays in the background. Click the tray icon to see the status, the balance, or the settings.",
  );
}
