// The state the tray and the Settings window both draw from (see tray-view.js
// for the shape). Read fresh on each call: the CLI can change the config too.
import { app } from "electron";
import { DEFAULT_PORT } from "haven-proxy/server";
import { loadConfig } from "haven-proxy/config";
import { currentBalance } from "./balance.js";
import { opencodeWarning } from "./opencode-sync.js";
import { proxyStatus } from "./proxy-controller.js";

export function currentView() {
  const { cfg } = loadConfig();
  return {
    appLabel: `Haven Proxy v${app.getVersion()}`, // release CI stamps the version from the tag
    port: DEFAULT_PORT,
    hasKey: Boolean(cfg.apiKey),
    proxy: proxyStatus(),
    balance: currentBalance(),
    warning: opencodeWarning(),
  };
}
