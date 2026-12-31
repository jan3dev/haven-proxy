// What the tray shows for a given state: menu rows, tooltip and icon variant.
// Pure on purpose (no Electron or haven-proxy import), so `npm test` at the repo
// root covers it without the app's dependencies installed.
//
// view = { appLabel, port, hasKey, proxy: { state, error }, balance: { status, text }, warning }
//   proxy.state:    "running" | "stopped" | "external" | "error"
//   balance.status: "pending" | "ok" | "empty" | "invalid_key" | "unreachable"

const TOOLTIP_MAX = 120; // Windows cuts a tray tooltip at 127 characters

export const localURL = (port) => `http://127.0.0.1:${port}/v1`;

export function statusLine({ proxy, port }) {
  switch (proxy.state) {
    case "running":  return `Running on 127.0.0.1:${port}`;
    case "external": return `Running (CLI instance on port ${port})`;
    case "error":    return `Error: ${proxy.error}`;
    default:         return "Stopped";
  }
}

// The balance, or the reason there is none.
export function balanceText({ hasKey, balance }) {
  if (!hasKey) return "No API key";
  switch (balance.status) {
    case "ok":          return balance.text;
    case "empty":       return "$0.00 (top up to send requests)";
    case "invalid_key": return "API key is not valid";
    case "unreachable": return "Not available";
    default:            return "Checking…";
  }
}

export function balanceLine(view) {
  const text = balanceText(view);
  // The two key problems are not balances, so they stand alone.
  return !view.hasKey || view.balance.status === "invalid_key" ? text : `Balance: ${text}`;
}

// States the user must act on. They get their own icon, because a dimmed icon
// alone cannot tell "stopped on purpose" from "broken".
export const needsAttention = ({ hasKey, proxy, balance }) =>
  proxy.state === "error" || (hasKey && ["empty", "invalid_key"].includes(balance.status));

// A CLI instance is not ours to stop, and without a key there is nothing to start.
export const canToggleProxy = ({ hasKey, proxy }) => hasKey && proxy.state !== "external";

export function iconVariant(view) {
  if (needsAttention(view)) return "attention";
  return view.proxy.state === "running" || view.proxy.state === "external" ? "running" : "stopped";
}

export function tooltip(view) {
  const text = `${view.appLabel}\n${statusLine(view)} · ${balanceLine(view)}`;
  return text.length > TOOLTIP_MAX ? `${text.slice(0, TOOLTIP_MAX - 1)}…` : text;
}

// Status first, then the few actions a tray needs. Every option lives in the
// Settings window: a native menu has no room to say what an option does.
export function menuTemplate(view, actions) {
  const { state } = view.proxy;
  const info = (label) => ({ label, enabled: false });
  return [
    info(view.appLabel),
    info(statusLine(view)),
    info(balanceLine(view)),
    ...(view.warning ? [info(view.warning)] : []),
    { type: "separator" },
    {
      label: state === "running" ? "Stop proxy" : "Start proxy",
      enabled: canToggleProxy(view),
      click: state === "running" ? actions.stopProxy : actions.startProxy,
    },
    { label: "Copy local URL", click: actions.copyLocalURL },
    { type: "separator" },
    { label: "Settings…", click: actions.openSettings },
    { label: "Open logs", click: actions.openLogs },
    { label: "Quit Haven Proxy", click: actions.quit },
  ];
}
