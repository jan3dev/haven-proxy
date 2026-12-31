// Config file management for haven-proxy credentials.
// Mirrors the pattern used by the SecureClient SDK's own CLI:
//   - Stored at ~/.haven-proxy/config.json (mode 0600, dir mode 0700)
//   - Written atomically via a tmp file + rename so a crash never corrupts it
//   - Env vars (HAVEN_API_KEY, HAVEN_BASE_URL) override saved values
//   - HAVEN_CONFIG overrides the config file path (useful for testing)
import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, rmdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { DEFAULT_BASE_URL, DEFAULT_PORT, DEFAULT_MODEL_ID, OLD_DEFAULT_MODEL_ID, MODELS, defaultModelId, opencodeModels } from "./defaults.js";

export { DEFAULT_BASE_URL };

export function configPath() {
  return process.env.HAVEN_CONFIG || join(homedir(), ".haven-proxy", "config.json");
}

// Load config from disk, then apply env var overrides.
// Returns { cfg: { apiKey, baseURL }, path }.
export function loadConfig() {
  const path = configPath();
  let cfg = { apiKey: "", baseURL: DEFAULT_BASE_URL };
  try {
    Object.assign(cfg, JSON.parse(readFileSync(path, "utf8")));
  } catch (err) {
    if (err.code !== "ENOENT") {
      process.stderr.write(
        `[haven-proxy] warning: cannot read ${path} (${err.message}); falling back to env/defaults\n`,
      );
    }
  }
  // Env vars override config file (flag overrides happen at the call site)
  if (process.env.HAVEN_BASE_URL) cfg.baseURL = process.env.HAVEN_BASE_URL.replace(/\/+$/, "");
  if (process.env.HAVEN_API_KEY) cfg.apiKey = process.env.HAVEN_API_KEY;
  return { cfg, path };
}

// Atomically write config to disk with restricted permissions.
export function saveConfig(cfg) {
  const path = configPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + ".tmp";
  writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
  return path;
}

// Remove the config file. Returns { path, removed }.
export function deleteConfig() {
  const path = configPath();
  try {
    rmSync(path);
    return { path, removed: true };
  } catch (err) {
    if (err.code === "ENOENT") return { path, removed: false };
    throw err;
  }
}

// The last catalog the backend gave us, beside the credentials it belongs with.
// Separate from config.json: that file is hand-editable and holds the API key,
// while this is a disposable cache we rewrite on every successful fetch.
export function catalogPath() {
  return process.env.HAVEN_CATALOG || join(dirname(configPath()), "catalog.json");
}

// Persist a fetched catalog so a later start without network still knows which
// models exist. Best-effort: a cache we can't write is not worth failing a login
// over. `fetchedAt` is what lets callers tell fresh from stale.
export function saveCatalog(models, now = Date.now()) {
  const path = catalogPath();
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = path + ".tmp";
    writeFileSync(tmp, JSON.stringify({ fetchedAt: now, models }, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, path);
    return path;
  } catch {
    return null;
  }
}

// Returns { fetchedAt, models } or null when absent or unusable.
export function loadCatalog() {
  try {
    const { fetchedAt, models } = JSON.parse(readFileSync(catalogPath(), "utf8"));
    if (!Number.isFinite(fetchedAt) || !Array.isArray(models) || !models.length) return null;
    return { fetchedAt, models };
  } catch {
    return null;
  }
}

// Load config and exit with a clear message if no API key is available.
export function requireAuth(flagApiKey) {
  const { cfg, path } = loadConfig();
  const apiKey = flagApiKey || cfg.apiKey;
  if (!apiKey) {
    console.error("[haven-proxy] No API key found. Run one of:");
    console.error("  haven-proxy login --api-key hvn1_…");
    console.error("  export HAVEN_API_KEY=hvn1_…");
    process.exit(1);
  }
  return { ...cfg, apiKey };
}

// Redact a key for display: show prefix + suffix only.
export function redactKey(key) {
  if (!key || key.length <= 12) return "***";
  return key.slice(0, 8) + "…" + key.slice(-4);
}

// Normalize a user-typed backend origin. Blank falls back to the default.
// HTTPS-only, per the trust boundary — the relay must never talk plaintext.
// Returns { baseURL } or { error } so both front-ends report it the same way.
export function normalizeBaseURL(input) {
  const trimmed = String(input ?? "").trim();
  if (!trimmed) return { baseURL: DEFAULT_BASE_URL };
  const stripped = trimmed.replace(/\/+$/, "");
  let url;
  try {
    url = new URL(stripped);
  } catch {
    return { error: `"${trimmed}" is not a valid URL — expected https://host` };
  }
  if (url.protocol !== "https:") {
    return { error: "Backend URL must use https:// — the relay never talks plaintext" };
  }
  // Callers append /api/v1/haven themselves, so a pasted full API URL would double up.
  if (url.pathname !== "/" || url.search || url.hash) {
    return { error: `Backend URL must be an origin only — try ${url.origin}` };
  }
  return { baseURL: url.origin };
}

// --- OpenCode provider registration ----------------------------------------

const OPENCODE_SCHEMA = "https://opencode.ai/config.json";
// The two provider ids we own; everything else in the file is the user's.
const MANAGED_IDS = ["haven", "haven-local"];

// The saved choices behind a registration, shared by the CLI and the tray app.
// Both are on unless the user turned them off.
export const opencodeExtras = (cfg) => ({
  setDefaultModel: cfg.opencodeDefaultModel !== false,
  externalDirPrompt: cfg.opencodeExternalDirPrompt !== false,
});

// A top-level `model` value is ours to remove only while it points at one of our providers.
const isManagedModel = (value) =>
  typeof value === "string" && MANAGED_IDS.some((id) => value.startsWith(`${id}/`));

// haven-local, not haven: the local proxy keeps the attestation warm, which is
// the whole point of defaulting — the in-process provider pays a cold handshake
// on the first prompt because OpenCode instantiates providers lazily.
const desiredDefaultModel = (models) => {
  const id = defaultModelId(models);
  return id ? `haven-local/${id}` : null;
};

// May we write our default over the current `model`? The write and the staleness
// check both use this predicate, and they must stay mirrored or `ensure` would
// rewrite the file on every run. Even with `keepExisting`, a Haven model the
// backend no longer serves is replaced: every request to it would fail.
const canSetDefaultModel = (doc, { catalog, keepExisting }) =>
  !keepExisting ||
  doc.model === undefined ||
  (isManagedModel(doc.model) &&
    Boolean(catalog?.length) &&
    !catalog.some((m) => m.id === doc.model.slice(doc.model.indexOf("/") + 1)));
// #semver: resolves against release tags, so users install the latest release
// instead of whatever is on main. `*` has no upper bound on purpose: a new
// major reaches every user with no range bump, so a breaking release needs care.
export const HAVEN_NPM_SPEC = "github:jan3dev/haven-proxy#semver:*";

// OpenCode resolves its global config through XDG paths rooted at $HOME on EVERY
// platform — there is no %APPDATA% branch, which is why the Windows path this used
// to return was silently ignored. It reads $OPENCODE_CONFIG as an explicit file
// override, else merges <dir>/config.json → opencode.json → opencode.jsonc.
export function opencodeConfigDir() {
  if (process.env.OPENCODE_CONFIG_DIR) return process.env.OPENCODE_CONFIG_DIR;
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode");
}

// We target opencode.json because JSON.stringify round-trips it safely, whereas
// rewriting a .jsonc would delete the user's comments.
export function opencodeConfigPath() {
  return process.env.OPENCODE_CONFIG || join(opencodeConfigDir(), "opencode.json");
}

// Blank counts as empty rather than a parse error: OpenCode's own first-run
// bootstrap can leave a 0-byte file behind, and JSON.parse("") throws.
function readJsonDoc(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return { doc: {}, existed: false };
    throw err;
  }
  if (!text.trim()) return { doc: {}, existed: true };
  try {
    return { doc: JSON.parse(text), existed: true };
  } catch (err) {
    throw new Error(`${path} is not valid JSON (${err.message})`);
  }
}

function writeJsonDoc(path, doc) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + ".tmp";
  writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n");
  renameSync(tmp, path);
}

// Only reachable via $OPENCODE_CONFIG. A blank or missing .jsonc is fine to write
// (valid JSON is valid JSONC); one with content has comments we must not destroy.
function assertWritable(path) {
  if (!path.endsWith(".jsonc")) return;
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  if (text.trim()) {
    throw new Error(
      `${path} is a .jsonc file with existing content — add the Haven provider by hand so its comments survive`,
    );
  }
}

// No apiKey in either entry: the in-process provider falls back to
// ~/.haven-proxy/config.json (mode 0600) and the local proxy carries the key
// itself, so nothing secret lands in a config file users share and diff.
function havenProviders(baseURL, proxyPort, models) {
  const origin = (baseURL || DEFAULT_BASE_URL).replace(/\/+$/, "");
  return {
    haven: {
      npm: HAVEN_NPM_SPEC,
      name: "Haven",
      // Only pin baseURL when it isn't the default; the provider resolves it otherwise.
      ...(origin !== DEFAULT_BASE_URL && { options: { baseURL: `${origin}/api/v1/haven` } }),
      models: opencodeModels(models),
    },
    "haven-local": {
      npm: "@ai-sdk/openai-compatible",
      name: "Haven (local proxy)",
      options: { baseURL: `http://127.0.0.1:${proxyPort}/v1` },
      models: opencodeModels(models),
    },
  };
}

// OpenCode allows paths outside the session folder by default. This rule makes
// it prompt first. It is top-level, so it covers every provider, not only ours.
const EXTERNAL_DIR_RULE = { action: "external_directory", resource: "*", effect: "ask" };

// The rule carries no owner marker, so an exact match is the only thing we treat as ours.
const isExternalDirRule = (rule) =>
  Object.entries(EXTERNAL_DIR_RULE).every(([key, value]) => rule?.[key] === value);

const hasExternalDirRule = (doc) =>
  Array.isArray(doc.permissions) && doc.permissions.some(isExternalDirRule);

// We add the rule only when the user has no outside-directory policy of their
// own, in either the current `permissions` array or the legacy `permission`
// object.
const canAddExternalDirRule = (doc) =>
  (doc.permissions === undefined || Array.isArray(doc.permissions)) &&
  !doc.permissions?.some((rule) => rule?.action === EXTERNAL_DIR_RULE.action) &&
  doc.permission?.external_directory === undefined;

// Does the file need our rule written? The write and the staleness check both use
// this (same mirroring contract as canSetDefaultModel). Without `keepExisting`,
// any other outside-directory policy counts too. A malformed `permissions` never does.
function needsExternalDirRule(doc, keepExisting) {
  if (keepExisting || canAddExternalDirRule(doc)) return canAddExternalDirRule(doc);
  if (doc.permissions !== undefined && !Array.isArray(doc.permissions)) return false;
  const rules = (doc.permissions ?? []).filter((rule) => rule?.action === EXTERNAL_DIR_RULE.action);
  return rules.length !== 1 || !isExternalDirRule(rules[0]) || doc.permission?.external_directory !== undefined;
}

// Drops any outside-directory policy already there, then appends ours last:
// OpenCode uses the last matching rule, so ours outranks a broad allow.
function writeExternalDirRule(doc) {
  const others = (doc.permissions ?? []).filter((rule) => rule?.action !== EXTERNAL_DIR_RULE.action);
  doc.permissions = [...others, { ...EXTERNAL_DIR_RULE }];
  if (doc.permission?.external_directory === undefined) return;
  delete doc.permission.external_directory;
  if (!Object.keys(doc.permission).length) delete doc.permission;
}

// Returns whether anything was removed. An emptied array goes too, so logout
// leaves no stub behind.
function stripExternalDirRule(doc) {
  if (!hasExternalDirRule(doc)) return false;
  doc.permissions = doc.permissions.filter((rule) => !isExternalDirRule(rule));
  if (!doc.permissions.length) delete doc.permissions;
  return true;
}

// A valid cost block already on disk, or null. Only the "haven" entry is
// consulted — both managed entries are always written together, so they agree.
function existingCost(doc, id) {
  const cost = doc.provider?.haven?.models?.[id]?.cost;
  const valid = (n) => Number.isFinite(n) && n >= 0;
  if (!valid(cost?.input) || !valid(cost?.output)) return null;
  return {
    input: cost.input,
    output: cost.output,
    ...(valid(cost.cache_read) && { cache_read: cost.cache_read }),
  };
}

// What to register. A catalog from the backend is authoritative — it decides both
// the model list and the prices. Without one we keep the built-in list but hold on
// to prices a previous successful fetch already wrote, so an offline
// re-login/tray-start doesn't regress them. Status and write both go through here,
// so `ensure` stays idempotent.
function resolveModels(doc, catalog) {
  if (catalog?.length) return catalog;
  return MODELS.map((m) => ({ ...m, cost: existingCost(doc, m.id) ?? m.cost }));
}

// Compare only what matters: on-disk key order is arbitrary, and extra fields a
// user added by hand are theirs to keep. A leftover options.apiKey from an older
// version counts as a mismatch so the next write scrubs it. Name, limits, cost
// and the capability fields count too, so a backend-published change propagates
// to existing registrations on the next ensure.
function sameEntry(actual, want) {
  return (
    actual?.npm === want.npm &&
    actual?.options?.baseURL === want.options?.baseURL &&
    !("apiKey" in (actual?.options ?? {})) &&
    Object.keys(actual?.models ?? {}).sort().join() === Object.keys(want.models).sort().join() &&
    Object.entries(want.models).every(([id, m]) => {
      const a = actual.models[id];
      return (
        a?.name === m.name &&
        JSON.stringify(a?.limit) === JSON.stringify(m.limit) &&
        a?.cost?.input === m.cost.input &&
        a?.cost?.output === m.cost.output &&
        a?.cost?.cache_read === m.cost.cache_read &&
        // undefined on both sides compares equal, so an absent field stays absent
        // without counting as stale.
        a?.tool_call === m.tool_call &&
        a?.attachment === m.attachment &&
        a?.reasoning === m.reasoning &&
        a?.status === m.status &&
        JSON.stringify(a?.modalities) === JSON.stringify(m.modalities)
      );
    })
  );
}

// Is our pair of entries present, and does it match what we'd write now?
// `catalog` (optional, from resolveCatalog) feeds the resolution in resolveModels.
// With `setDefaultModel` and `externalDirPrompt`, a default model or an
// outside-directory rule that a save would write also counts as stale.
export function opencodeProviderStatus(baseURL, { proxyPort = DEFAULT_PORT, catalog, setDefaultModel, externalDirPrompt, keepExisting = true } = {}) {
  const path = opencodeConfigPath();
  let doc;
  try {
    ({ doc } = readJsonDoc(path));
  } catch {
    return { path, registered: false, stale: true }; // malformed: let a write report why
  }
  const models = resolveModels(doc, catalog);
  const want = havenProviders(baseURL, proxyPort, models);
  const registered = MANAGED_IDS.every((id) => Boolean(doc.provider?.[id]));
  let stale = !registered || MANAGED_IDS.some((id) => !sameEntry(doc.provider[id], want[id]));
  if (setDefaultModel && !stale) {
    const desired = desiredDefaultModel(models);
    stale = Boolean(desired && doc.model !== desired && canSetDefaultModel(doc, { catalog, keepExisting }));
  }
  if (externalDirPrompt && !stale) stale = needsExternalDirRule(doc, keepExisting);
  return { path, registered, stale };
}

// Merge both Haven provider entries into the global OpenCode config. Creates the
// file if absent; preserves every other provider and top-level key. With
// `setDefaultModel`, also points OpenCode's top-level `model` at haven-local for
// a faster first prompt (`defaultModel` reports our default when it is in place,
// `keptModel` a value we left alone).
// With `externalDirPrompt`, also makes OpenCode ask before it touches a path
// outside the session folder. The result's `externalDirPrompt` is "set" when our
// rule is in place, "kept" when the user's own policy stays, else null.
// `keepExisting: false` lets both replace a value the user set. It is a per-call
// choice (the tray app's one-time "Replace" action), never a saved mode.
export function saveOpencodeProvider(baseURL, { proxyPort = DEFAULT_PORT, catalog, setDefaultModel, externalDirPrompt, keepExisting = true } = {}) {
  const path = opencodeConfigPath();
  assertWritable(path);
  const { doc, existed } = readJsonDoc(path);
  const otherProviders = Object.keys(doc.provider || {}).filter((k) => !MANAGED_IDS.includes(k));
  if (!doc.$schema) doc.$schema = OPENCODE_SCHEMA;
  const models = resolveModels(doc, catalog);
  // Spread over the old entries so a plaintext key an older version wrote is dropped.
  doc.provider = {
    ...doc.provider,
    ...havenProviders(baseURL, proxyPort, models),
  };
  let defaultModel = null;
  let keptModel = null;
  if (setDefaultModel) {
    const desired = desiredDefaultModel(models);
    if (desired && (doc.model === desired || canSetDefaultModel(doc, { catalog, keepExisting }))) {
      doc.model = defaultModel = desired;
    } else if (desired) {
      keptModel = doc.model;
    }
  }
  let externalDir = null;
  if (externalDirPrompt) {
    if (needsExternalDirRule(doc, keepExisting)) writeExternalDirRule(doc);
    externalDir = hasExternalDirRule(doc) ? "set" : "kept";
  }
  writeJsonDoc(path, doc);
  return { path, existed, otherProviders, defaultModel, keptModel, externalDirPrompt: externalDir };
}

// Registration has to be re-assertable: users who installed before the path fix,
// or who wiped their OpenCode config, would otherwise never be repaired.
export function ensureOpencodeProvider(baseURL, opts = {}) {
  const { path, registered, stale } = opencodeProviderStatus(baseURL, opts);
  if (registered && !stale) return { path, changed: false };
  return { ...saveOpencodeProvider(baseURL, opts), changed: true };
}

// Move a default model an earlier release wrote to the current default. Runs once
// per install (flag in our own config), so a user who then picks the old model
// again keeps it. Call before the registration, which repairs the value if the
// backend doesn't serve the new default.
export function migrateOpencodeDefaultModel() {
  // Raw file, not loadConfig: env overrides must not get persisted here.
  const { doc: cfg } = readJsonDoc(configPath());
  if (cfg.opencodeDefaultMigrated) return { migrated: false };
  const path = opencodeConfigPath();
  const { doc } = readJsonDoc(path);
  const migrated =
    opencodeExtras(cfg).setDefaultModel && doc.model === `haven-local/${OLD_DEFAULT_MODEL_ID}`;
  if (migrated) {
    assertWritable(path);
    doc.model = `haven-local/${DEFAULT_MODEL_ID}`;
    writeJsonDoc(path, doc);
  }
  saveConfig({ ...cfg, opencodeDefaultMigrated: true });
  return { migrated };
}

// Remove both Haven provider entries from the global OpenCode config on logout.
// A managed default model goes with them — left behind it would point OpenCode
// at a provider that no longer exists. A third-party default stays. Our
// outside-directory rule goes too, so logout restores OpenCode's own behavior.
export function removeOpencodeProvider() {
  const path = opencodeConfigPath();
  const { doc, existed } = readJsonDoc(path);
  if (!existed) return { path, removed: false };
  const present = MANAGED_IDS.filter((id) => doc.provider?.[id]);
  const ownsModel = isManagedModel(doc.model);
  if (!present.length && !ownsModel && !hasExternalDirRule(doc)) return { path, removed: false };
  assertWritable(path);
  for (const id of present) delete doc.provider[id];
  if (present.length && !Object.keys(doc.provider).length) delete doc.provider;
  if (ownsModel) delete doc.model;
  stripExternalDirRule(doc);
  writeJsonDoc(path, doc);
  return { path, removed: true };
}

// Drop our outside-directory rule but keep the provider entries (the tray
// app's toggle turning off, or `login --no-external-dir-prompt`).
export function removeOpencodeExternalDirPrompt() {
  const path = opencodeConfigPath();
  const { doc, existed } = readJsonDoc(path);
  if (!existed || !hasExternalDirRule(doc)) return { path, removed: false };
  assertWritable(path);
  stripExternalDirRule(doc);
  writeJsonDoc(path, doc);
  return { path, removed: true };
}

// Unset our default model but keep the provider entries (the tray app's
// "default model" toggle turning off).
export function removeOpencodeDefaultModel() {
  const path = opencodeConfigPath();
  const { doc, existed } = readJsonDoc(path);
  if (!existed || !isManagedModel(doc.model)) return { path, removed: false };
  assertWritable(path);
  delete doc.model;
  writeJsonDoc(path, doc);
  return { path, removed: true };
}

// What opencode.json holds now for each setting we manage, so a UI can show the
// real value and whose it is: "haven" is ours, "other" is the user's own (kept
// unless they ask for a one-time replace), "none" is unset. A `permissions` value
// that is not a list is "malformed", and no write of ours changes it.
export function opencodeSettingsStatus() {
  const path = opencodeConfigPath();
  try {
    const { doc } = readJsonDoc(path);
    const defaultModel =
      doc.model === undefined
        ? { state: "none" }
        : { state: isManagedModel(doc.model) ? "haven" : "other", value: String(doc.model) };
    const externalDir = hasExternalDirRule(doc) ? "haven"
      : doc.permissions !== undefined && !Array.isArray(doc.permissions) ? "malformed"
      : canAddExternalDirRule(doc) ? "none"
      : "other";
    const registered = MANAGED_IDS.every((id) => Boolean(doc.provider?.[id]));
    return { path, registered, defaultModel, externalDir };
  } catch (err) {
    return { path, error: err.message };
  }
}

// A successful write can still be overridden: OpenCode merges the global
// config.json → opencode.json → opencode.jsonc (later wins), then project configs
// found walking up from cwd, then $OPENCODE_CONFIG. Return the higher-precedence
// files that also define a "haven" provider, so callers can say so instead of
// implying the write took effect. Pass cwd: null to skip the walk-up (the tray
// app's cwd is wherever Electron was launched, which means nothing).
export function opencodeShadowingConfigs(target = opencodeConfigPath(), { cwd = process.cwd() } = {}) {
  const found = [];
  const consider = (path) => {
    if (!path || resolve(path) === resolve(target)) return;
    let text;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      return;
    }
    // Text match, not a parse: a .jsonc may carry comments and we ship no JSONC parser.
    if (/"haven"\s*:/.test(text)) found.push(path);
  };

  consider(join(opencodeConfigDir(), "opencode.jsonc")); // the only global file that outranks ours
  if (cwd) {
    const names = ["opencode.json", "opencode.jsonc", ".opencode/opencode.json", ".opencode/opencode.jsonc"];
    for (let dir = resolve(cwd), prev = ""; dir !== prev; prev = dir, dir = dirname(dir)) {
      for (const name of names) consider(join(dir, name));
    }
  }
  consider(process.env.OPENCODE_CONFIG);
  return found;
}

// Before the path fix, Windows installs wrote the provider — including a plaintext
// hvn1_ key — to %APPDATA%\opencode\opencode.json, which OpenCode never reads.
// Scrub that dead file rather than leaving a key lying in it.
export function pruneLegacyOpencodeConfig() {
  if (process.platform !== "win32") return { path: null, pruned: false };
  const appdata = process.env.APPDATA || join(homedir(), "AppData", "Roaming");
  const path = join(appdata, "opencode", "opencode.json");
  if (resolve(path) === resolve(opencodeConfigPath())) return { path, pruned: false };

  let doc, existed;
  try {
    ({ doc, existed } = readJsonDoc(path));
  } catch {
    return { path, pruned: false }; // malformed leftover: not ours to repair
  }
  if (!existed) return { path, pruned: false };
  const present = MANAGED_IDS.filter((id) => doc.provider?.[id]);
  const ownsModel = isManagedModel(doc.model);
  if (!present.length && !ownsModel) return { path, pruned: false };

  for (const id of present) delete doc.provider[id];
  if (present.length && !Object.keys(doc.provider).length) delete doc.provider;
  if (ownsModel) delete doc.model;
  if (!Object.keys(doc).some((k) => k !== "$schema")) {
    rmSync(path); // nothing but the schema stub left — drop the file entirely
    try {
      rmdirSync(dirname(path));
    } catch {} // only succeeds while empty, which is the point
  } else {
    writeJsonDoc(path, doc);
  }
  return { path, pruned: true };
}

// Prompt for the API key on stdin, hiding input on a TTY.
export async function promptApiKey() {
  const { createInterface } = await import("node:readline");
  return new Promise((resolve, reject) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
    // Suppress echo so the key isn't visible in the terminal.
    // Set this before writing the prompt so readline's terminal setup is done first —
    // writing before createInterface can be clobbered by readline's raw-mode init on Windows.
    rl._writeToOutput = () => {};
    process.stderr.write("Enter Haven API key (hvn1_…): ");
    rl.question("", (answer) => {
      process.stderr.write("\n");
      rl.close();
      resolve(answer.trim());
    });
    rl.on("error", reject);
  });
}
