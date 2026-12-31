// Haven Proxy tray app: runs the localhost proxy (src/server.js via the
// haven-proxy package) in-process in Electron's main process. A tray icon with
// a short menu, plus one Settings window that is also the first-run screen.
// Packaged builds are GUI-subsystem, so nothing ever opens a console.
//
// This file only wires the parts together:
//   proxy-controller.js  the proxy and its state
//   balance.js           the key's balance, cached
//   opencode-sync.js     what the app writes to the OpenCode config
//   settings-window.js   the Settings window and its IPC
//   tray-view.js         what the tray shows for a state (pure, tested)
import { app, Tray, Menu, nativeTheme } from "electron";
import { readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig, saveConfig, configPath } from "haven-proxy/config";
import { refreshBalance } from "./balance.js";
import { onChange } from "./change-bus.js";
import { currentView } from "./current-view.js";
import { closeLog, log } from "./log.js";
import { setLaunchAtLogin } from "./login-item.js";
import { syncOpencode } from "./opencode-sync.js";
import { OPENCODE_KEYS } from "./options.js";
import { probeExternal, proxyStatus, startProxy, stopProxy } from "./proxy-controller.js";
import { openSettings } from "./settings-window.js";
import { copyLocalURL, openLogs } from "./shell-actions.js";
import { trayIcon } from "./tray-icon.js";
import { iconVariant, menuTemplate, tooltip } from "./tray-view.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const LINUX_STATUS_POLL_MS = 10 * 60 * 1000;
const isLinux = process.platform === "linux";

let tray = null;

// Windows toast notifications are attributed by AppUserModelID — without this
// matching the installer's shortcut (electron-builder appId), Windows either
// drops the toast or shows it only briefly. Must be set before whenReady().
if (process.platform === "win32") app.setAppUserModelId("com.jan3.haven-proxy");

if (!app.requestSingleInstanceLock()) app.exit(0);
// The tray icon can be tucked into the overflow area, so a second launch opens
// the window — without this, relaunching looks like it did nothing at all.
app.on("second-instance", openSettings);
// Tray app: keep running with no windows.
app.on("window-all-closed", () => {});

// --- tray ------------------------------------------------------------------

async function quit() {
  await stopProxy();
  closeLog();
  tray?.destroy();
  app.quit();
}

const menuActions = { startProxy, stopProxy, copyLocalURL, openSettings, openLogs, quit };

const buildMenu = () => Menu.buildFromTemplate(menuTemplate(currentView(), menuActions));

function refreshTray() {
  if (!tray) return;
  const view = currentView();
  // Also redraws when the system theme flips: the glyph is picked for the
  // current light/dark tray background.
  tray.setImage(trayIcon(iconVariant(view)));
  tray.setToolTip(tooltip(view));
  // Linux cannot pop a menu up on click, so it keeps one attached and current.
  if (isLinux) tray.setContextMenu(buildMenu());
}

async function refreshStatus() {
  refreshBalance();
  // Re-probe so the app self-heals into startable once the CLI instance stops.
  if (["external", "error"].includes(proxyStatus().state)) await probeExternal();
}

// macOS and Windows build the menu on every open, so the status is current.
async function showMenu() {
  await refreshStatus();
  tray.popUpContextMenu(buildMenu());
}

app.whenReady().then(async () => {
  if (process.platform === "darwin") app.dock.hide();
  tray = new Tray(trayIcon("stopped"));
  nativeTheme.on("updated", refreshTray);
  onChange(refreshTray);
  if (isLinux) {
    // No hover or open event to hook here, so keep the status fresh slowly.
    setInterval(refreshStatus, LINUX_STATUS_POLL_MS).unref();
  } else {
    tray.on("click", showMenu);
    tray.on("right-click", showMenu);
    // A menu cannot change while it is open. Hover comes first, so the balance
    // is usually fresh by the time the menu or the tooltip shows.
    tray.on("mouse-enter", () => refreshBalance());
  }
  refreshTray();

  consumeInstallOptions();
  if (loadConfig().cfg.apiKey) {
    syncOpencode();
    await startProxy();
    refreshBalance({ force: true });
  } else {
    openSettings(); // first run: ask for the key
  }
  // A long-running tray should pick up backend price changes without a restart;
  // the sync only writes when something actually changed.
  setInterval(() => syncOpencode(), DAY_MS).unref();
});

// The Windows installer writes an option seed on fresh installs (see
// build/installer.nsh). Honor it once — only for keys the config doesn't
// already have — then delete it. Never present on macOS/Linux, where the
// first-run screen asks the same questions instead.
function consumeInstallOptions() {
  const seedPath = join(dirname(configPath()), "install-options.json");
  let seed;
  try {
    seed = JSON.parse(readFileSync(seedPath, "utf8"));
  } catch {
    return; // missing or malformed — nothing to consume
  }
  try {
    const { cfg } = loadConfig();
    const patch = {};
    for (const key of OPENCODE_KEYS) {
      if (typeof seed[key] === "boolean" && !(key in cfg)) patch[key] = seed[key];
    }
    if (Object.keys(patch).length) saveConfig({ ...cfg, ...patch });
    if (seed.launchAtLogin === true) {
      const warning = setLaunchAtLogin(true);
      if (warning) log().warn(warning);
    }
  } finally {
    rmSync(seedPath, { force: true });
  }
}
