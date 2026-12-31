// The Settings window: the first-run screen (paste the key, pick the options)
// and every later setting. The renderer (settings.js) only draws the state
// built here, so all wording, redaction and decisions stay in this process.
import { app, BrowserWindow, dialog, ipcMain, screen } from "electron";
import { join } from "node:path";
import { DEFAULT_PORT } from "haven-proxy/server";
import {
  loadConfig,
  saveConfig,
  configPath,
  opencodeSettingsStatus,
  redactKey,
  normalizeBaseURL,
  DEFAULT_BASE_URL,
} from "haven-proxy/config";
import { validateKey, formatBalance } from "haven-proxy/relay";
import { logPath } from "haven-proxy/daemon";
import { onChange } from "./change-bus.js";
import { recordBalance, refreshBalance } from "./balance.js";
import { currentView } from "./current-view.js";
import { launchAtLogin, launchAtLoginAvailable, setLaunchAtLogin } from "./login-item.js";
import { notifyRunning } from "./notify.js";
import { replaceWithHaven, setOpencodeOption, syncOpencode } from "./opencode-sync.js";
import { OPTIONS, OPENCODE_KEYS, installChoices, opencodeRows, showInstallChoices } from "./options.js";
import { proxyStatus, restartProxy, startProxy, stopProxy } from "./proxy-controller.js";
import { copyLocalURL, openLogs, openOpencodeConfig } from "./shell-actions.js";
import { balanceText, canToggleProxy, localURL, statusLine } from "./tray-view.js";

const WIDTH = 560;
const SCREEN_MARGIN = 80; // room for the title bar and the taskbar

let win = null;

export function openSettings() {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
    return;
  }
  refreshBalance();
  win = new BrowserWindow({
    width: WIDTH,
    height: 560,
    show: false, // until the page has drawn, so the first height change is not visible
    resizable: false,
    autoHideMenuBar: true,
    title: "Haven Proxy",
    webPreferences: { preload: join(import.meta.dirname, "preload.cjs") },
  });
  win.loadFile("settings.html");
  win.once("ready-to-show", () => win?.show());
  win.on("closed", () => {
    win = null;
  });
}

// The page reports its height, so the window fits each tab and the first-run
// screen without a scrollbar. On a small screen the page scrolls instead.
ipcMain.on("haven:content-height", (_event, height) => {
  if (!win || !Number.isFinite(height)) return;
  const { workAreaSize } = screen.getDisplayMatching(win.getBounds());
  win.setContentSize(WIDTH, Math.round(Math.min(height, workAreaSize.height - SCREEN_MARGIN)));
});

onChange(() => win?.webContents.send("haven:state", settingsState()));

// --- state for the renderer -------------------------------------------------

function settingsState() {
  const { cfg } = loadConfig();
  const view = currentView();
  const { state } = view.proxy;
  const opencode = opencodeSettingsStatus();
  return {
    version: app.getVersion(),
    firstRun: !view.hasKey,
    pill: {
      text: { running: "Running", external: "Running (CLI)", error: "Error" }[state] ?? "Stopped",
      tone: state === "error" ? "error" : state === "stopped" ? "" : "ok",
    },
    account: {
      // Redacted here, so the key itself never reaches the renderer.
      redactedKey: view.hasKey ? redactKey(cfg.apiKey) : null,
      balance: {
        text: balanceText(view),
        tone: { ok: "ok", empty: "warn", invalid_key: "error" }[view.balance.status] ?? "",
      },
      baseURL: cfg.baseURL || DEFAULT_BASE_URL,
      defaultBaseURL: DEFAULT_BASE_URL,
    },
    choices: showInstallChoices(cfg)
      ? installChoices({ launchAtLoginAvailable: launchAtLoginAvailable() })
      : null,
    proxy: {
      status: statusLine(view),
      running: state === "running",
      canToggle: canToggleProxy(view),
      localURL: localURL(DEFAULT_PORT),
    },
    opencode: {
      rows: opencodeRows(cfg, opencode),
      path: opencode.path,
      problem: opencode.error || view.warning || null,
    },
    general: {
      rows: [
        {
          key: "launchAtLogin",
          label: OPTIONS.launchAtLogin.label,
          help: launchAtLoginAvailable()
            ? OPTIONS.launchAtLogin.help
            : "Available in the installed app only, not in a development run.",
          checked: launchAtLogin(),
          disabled: !launchAtLoginAvailable(),
        },
      ],
      logPath: logPath(),
      configPath: configPath(),
    },
  };
}

// --- IPC ------------------------------------------------------------------

ipcMain.handle("haven:get-state", settingsState);

// Each handler answers { ok } or { ok: false, error }, so the window can say
// what went wrong next to the control instead of in a system dialog. A handler
// can also answer { ok: false } alone: the user cancelled, and nothing is wrong.
const guarded = (handler) => async (_event, ...args) => {
  try {
    return { ok: true, ...(await handler(...args)) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
};

ipcMain.handle(
  "haven:set-option",
  guarded(async (key, enabled) => {
    if (key === "launchAtLogin") return { warning: setLaunchAtLogin(Boolean(enabled)) };
    if (!OPENCODE_KEYS.includes(key)) throw new Error(`Unknown option: ${key}`);
    await setOpencodeOption(key, Boolean(enabled));
  }),
);

// Overwriting a value the user set is not undoable — name it before doing it.
ipcMain.handle(
  "haven:replace",
  guarded(async (key) => {
    const { defaultModel } = opencodeSettingsStatus();
    const what = {
      opencodeDefaultModel: `your OpenCode default model "${defaultModel?.value}"`,
      opencodeExternalDirPrompt: "your OpenCode external_directory rules",
    }[key];
    if (!what) throw new Error(`Unknown option: ${key}`);
    const { response } = await dialog.showMessageBox(win, {
      type: "warning",
      buttons: ["Replace", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      message: `Replace ${what} with Haven's?`,
      detail: "Haven does not keep a copy of the old value.",
    });
    if (response !== 0) return { ok: false };
    await replaceWithHaven(key);
  }),
);

const ACTIONS = {
  startProxy,
  stopProxy,
  copyLocalURL,
  openLogs,
  openOpencodeConfig,
  close: () => win?.close(),
};

ipcMain.handle("haven:action", async (_event, name) => {
  if (!Object.hasOwn(ACTIONS, name)) return { error: `Unknown action: ${name}` };
  const error = await ACTIONS[name]();
  return typeof error === "string" && error ? { error } : {};
});

// --- saving the key and the backend ---------------------------------------------

// First-run answers, validated. Absent answers fall back to the defaults, and
// every key is written, so the question is not asked again.
function readChoices(choices = {}) {
  const pick = (key) => (typeof choices[key] === "boolean" ? choices[key] : OPTIONS[key].default);
  return {
    saved: Object.fromEntries(OPENCODE_KEYS.map((key) => [key, pick(key)])),
    launchAtLogin: pick("launchAtLogin"),
  };
}

// Once the new values are accepted: persist them (even when Haven was unreachable
// or rejected the key, like the CLI's login), re-register with OpenCode
// best-effort, and restart the relay so it picks the change up.
async function applyAccount(cfg, { apiKey, baseURL, choices }, result) {
  const firstRun = !cfg.apiKey;
  saveConfig({ ...cfg, ...choices?.saved, apiKey, baseURL });
  let warning =
    result.reason === "unreachable" ? "Could not reach Haven to verify. Saved anyway."
    : result.reason === "invalid_key" ? "Saved, but this key is not valid for the backend. Requests will fail."
    : null;
  if (choices?.launchAtLogin) warning = setLaunchAtLogin(true) ?? warning;
  recordBalance(result);
  // The backend may have changed, so this also fetches that backend's prices.
  const syncError = await syncOpencode();
  if (syncError) warning = `Saved, but could not update the OpenCode config: ${syncError}`;
  await restartProxy();
  const { state } = proxyStatus();
  if (firstRun && (state === "running" || state === "external")) notifyRunning();
  return {
    ok: true,
    warning,
    balance: result.ok ? formatBalance(result) : null,
    emptyBalance: result.reason === "empty_balance",
  };
}

// Key and backend save as one unit, and the typed key is verified against the
// typed backend. Verifying either half against the stored other half made "new
// key + new backend" impossible: it only worked backend-first, which is exactly
// what a stored key the new backend rejects blocks. The two gates below answer
// with a flag the renderer echoes back, so all wording and redaction stay here.
ipcMain.handle("haven:save-account", async (_event, payload = {}) => {
  const { confirmReplace = false, force = false } = payload;
  const apiKey = String(payload.apiKey ?? "").trim();
  const { cfg } = loadConfig();

  const url = normalizeBaseURL(payload.baseURL);
  if (url.error) return { ok: false, error: url.error };
  const { baseURL } = url;

  // An empty key field means "keep the stored one" — the field starts empty on
  // every open, so the user can change the backend alone without retyping it.
  const effectiveKey = apiKey || cfg.apiKey;
  if (!effectiveKey) {
    if (baseURL === cfg.baseURL) return { ok: false, error: "API key is required." };
    // Nothing to validate against yet — just persist it for when a key is entered.
    // Deliberately no OpenCode entry either: without a key its models would fail.
    saveConfig({ ...cfg, baseURL });
    return {
      ok: true,
      warning: "Backend URL saved. Enter an API key to start the proxy.",
      balance: null,
      emptyBalance: false,
    };
  }

  // Discarding a working key is not undoable — name both before doing it.
  if (apiKey && cfg.apiKey && apiKey !== cfg.apiKey && !confirmReplace) {
    return { ok: false, confirm: { from: redactKey(cfg.apiKey), to: redactKey(apiKey) } };
  }

  const result = await validateKey(`${baseURL}/api/v1/haven`, effectiveKey);
  // A 401 blocks once, then yields: a rejected key must never be a dead end.
  if (result.reason === "invalid_key" && !force) {
    return { ok: false, error: `The key is not valid for ${baseURL}.`, canForce: true };
  }
  const choices = showInstallChoices(cfg) ? readChoices(payload.choices) : null;
  return applyAccount(cfg, { apiKey: effectiveKey, baseURL, choices }, result);
});
