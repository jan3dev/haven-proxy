// Everything the app writes to the user's OpenCode config.
import {
  loadConfig,
  saveConfig,
  opencodeExtras,
  migrateOpencodeDefaultModel,
  saveOpencodeProvider,
  ensureOpencodeProvider,
  removeOpencodeProvider,
  removeOpencodeDefaultModel,
  removeOpencodeExternalDirPrompt,
  opencodeShadowingConfigs,
  pruneLegacyOpencodeConfig,
  DEFAULT_BASE_URL,
} from "haven-proxy/config";
import { resolveCatalog } from "haven-proxy/catalog";
import { notifyChange } from "./change-bus.js";
import { log } from "./log.js";

let warning = ""; // why the last sync did not take effect, for the tray and the window

export const opencodeWarning = () => warning;

// Best-effort catalog fetch, so the model picker lists what the backend actually
// serves at today's prices. `undefined` on total failure keeps whatever was
// written before — see resolveModels in config.js.
async function fetchCatalogModels(baseURL) {
  const root = `${(baseURL || DEFAULT_BASE_URL).replace(/\/+$/, "")}/api/v1/haven`;
  const { models, source } = await resolveCatalog(root);
  return source === "builtin" ? undefined : models;
}

// Re-assert the provider entries: an install from before the config-path fix, or
// an OpenCode config the user wiped, would otherwise stay broken forever with
// nothing to hint at why Haven models never show up. Runs on each start, daily
// (to pick up price changes), and after a key or backend change. Returns the
// write error, or null.
export async function syncOpencode() {
  const { cfg } = loadConfig();
  let next = "";
  let error = null;
  // Keyless entries would list models that fail on first use, and an opt-out
  // already removed the entries.
  if (cfg.apiKey && cfg.registerOpencode !== false) {
    const catalog = await fetchCatalogModels(cfg.baseURL);
    try {
      if (migrateOpencodeDefaultModel().migrated) log().info("moved OpenCode's default model to the current Haven default");
      const { path, changed } = ensureOpencodeProvider(cfg.baseURL, { catalog, ...opencodeExtras(cfg) });
      if (changed) log().info(`registered Haven providers in ${path}`);
      // cwd is wherever Electron was launched, so only check the global-dir override.
      const [shadow] = opencodeShadowingConfigs(path, { cwd: null });
      if (shadow) next = `OpenCode config overridden by ${shadow}`;
      const legacy = pruneLegacyOpencodeConfig();
      if (legacy.pruned) log().info(`cleaned up obsolete ${legacy.path}`);
    } catch (err) {
      error = err.message;
      next = `OpenCode config: ${error}`;
      log().warn(`could not update the OpenCode config: ${error}`);
    }
  }
  warning = next;
  notifyChange();
  return error;
}

const REMOVERS = {
  registerOpencode: removeOpencodeProvider, // also strips a default model and outside-folder rule we own
  opencodeDefaultModel: removeOpencodeDefaultModel,
  opencodeExternalDirPrompt: removeOpencodeExternalDirPrompt,
};

// Turn one saved OpenCode option on or off and apply it at once. Throws when
// the config cannot be written, and then the saved choice does not change.
export async function setOpencodeOption(key, enabled) {
  const { cfg } = loadConfig();
  const next = { ...cfg, [key]: enabled };
  if (enabled) {
    saveOpencodeProvider(next.baseURL, { catalog: await fetchCatalogModels(next.baseURL), ...opencodeExtras(next) });
  } else {
    REMOVERS[key]();
  }
  // Persist only after the write succeeded, so flag and on-disk state converge.
  saveConfig(next);
  warning = "";
  notifyChange();
}

// The one-time "Replace" action: write Haven's value over the user's own, for
// this option only. Nothing is saved, so a later hand edit of theirs stays.
export async function replaceWithHaven(key) {
  const { cfg } = loadConfig();
  saveOpencodeProvider(cfg.baseURL, {
    catalog: await fetchCatalogModels(cfg.baseURL),
    setDefaultModel: key === "opencodeDefaultModel",
    externalDirPrompt: key === "opencodeExternalDirPrompt",
    keepExisting: false,
  });
  notifyChange();
}
