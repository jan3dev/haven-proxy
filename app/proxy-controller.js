// Runs the localhost proxy in this process and tracks its state.
//
// Deliberate difference from the CLI daemon: this does NOT write
// ~/.haven-proxy/proxy.json (else `haven-proxy stop` would kill the whole app
// via its pid). CLI `status` therefore reports "not running" while the app
// serves the port. The app detects the reverse case (a CLI daemon already on
// the port) and shows it as "external".
import { createProxyServer, DEFAULT_PORT } from "haven-proxy/server";
import { loadConfig, DEFAULT_BASE_URL } from "haven-proxy/config";
import { notifyChange } from "./change-bus.js";
import { openLog } from "./log.js";

let proxy = null; // handle from createProxyServer while running
let state = "stopped"; // "running" | "stopped" | "external" | "error"
let lastError = "";

export const proxyStatus = () => ({ state, error: lastError });

function setState(next, error = "") {
  state = next;
  lastError = error;
  notifyChange();
}

export async function startProxy() {
  if (proxy) return;
  const { cfg } = loadConfig(); // fresh read — the CLI may have changed it
  if (!cfg.apiKey) return;
  try {
    const candidate = createProxyServer({
      apiKey: cfg.apiKey,
      baseURL: (cfg.baseURL || DEFAULT_BASE_URL).replace(/\/+$/, ""),
      log: openLog(),
    });
    await candidate.listen({ port: DEFAULT_PORT });
    proxy = candidate;
    setState("running");
  } catch (err) {
    if (err?.code !== "EADDRINUSE") return setState("error", err?.message || String(err));
    await probeExternal();
    if (state !== "external") setState("error", `Port ${DEFAULT_PORT} is in use by another program`);
  }
}

export async function stopProxy() {
  if (!proxy) return;
  const closing = proxy;
  proxy = null;
  setState("stopped");
  // server.close() waits for in-flight relays, which can be minutes — cap it.
  await Promise.race([closing.close(), new Promise((r) => setTimeout(r, 2000))]);
  closing.server.closeAllConnections();
}

// Picks up a new key or backend. A CLI instance is not ours to restart.
export async function restartProxy() {
  if (state === "external") return;
  await stopProxy();
  await startProxy();
}

// Is another haven-proxy (the CLI daemon) serving the port? Also re-run while
// in "external" or "error", so the app becomes startable once that one stops.
export async function probeExternal() {
  if (proxy) return; // we own the port after all
  try {
    const res = await fetch(`http://127.0.0.1:${DEFAULT_PORT}/health`, {
      signal: AbortSignal.timeout(1000),
    });
    if (res.ok) return setState("external");
  } catch {}
  if (state === "external") setState("stopped"); // the CLI instance went away
}
