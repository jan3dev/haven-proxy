// Tests for the OpenCode provider registration in src/config.js — `npm test`.
//
// Every case redirects the config dir (and %APPDATA%, for the legacy prune) at a
// fresh temp dir, so nothing here can touch the developer's real ~/.config or
// leak state between tests. No network is involved at all.
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import {
  MODELS,
  MODEL_IDS,
  DEFAULT_BASE_URL,
  DEFAULT_PORT,
  DEFAULT_LIMIT,
  DEFAULT_MODEL_ID,
  defaultModelId,
} from "../src/defaults.js";
import {
  HAVEN_NPM_SPEC,
  opencodeConfigDir,
  opencodeConfigPath,
  opencodeProviderStatus,
  saveOpencodeProvider,
  ensureOpencodeProvider,
  removeOpencodeProvider,
  migrateOpencodeDefaultModel,
  removeOpencodeDefaultModel,
  removeOpencodeExternalDirPrompt,
  opencodeSettingsStatus,
  opencodeShadowingConfigs,
  pruneLegacyOpencodeConfig,
} from "../src/config.js";

const ENV_KEYS = ["HAVEN_CONFIG", "OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "XDG_CONFIG_HOME", "APPDATA"];
const ids = () => [...MODEL_IDS].sort().join();

// A catalog as resolveCatalog would hand one over: the built-in list, with per-id
// cost overrides applied.
const catalogOf = (costs = {}) =>
  MODELS.map((m) => ({ ...m, cost: costs[m.id] ?? m.cost }));

// The cost block as it lands in opencode.json: without a cached rate, cached
// prompt tokens are priced as input.
const written = (cost) => ({ ...cost, cache_read: cost.cache_read ?? cost.input });

let dir;
let saved;

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  dir = mkdtempSync(join(tmpdir(), "haven-oc-"));
  process.env.OPENCODE_CONFIG_DIR = dir;
  process.env.HAVEN_CONFIG = join(dir, "haven", "config.json");
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dir, { recursive: true, force: true });
});

const read = () => JSON.parse(readFileSync(opencodeConfigPath(), "utf8"));
const write = (doc) => writeFileSync(opencodeConfigPath(), JSON.stringify(doc, null, 2));

describe("opencodeConfigPath", () => {
  test("honors OPENCODE_CONFIG_DIR", () => {
    assert.equal(opencodeConfigPath(), join(dir, "opencode.json"));
  });

  test("honors XDG_CONFIG_HOME", () => {
    delete process.env.OPENCODE_CONFIG_DIR;
    process.env.XDG_CONFIG_HOME = join(dir, "xdg");
    assert.equal(opencodeConfigDir(), join(dir, "xdg", "opencode"));
    assert.equal(opencodeConfigPath(), join(dir, "xdg", "opencode", "opencode.json"));
  });

  test("OPENCODE_CONFIG names an explicit file and outranks the dir", () => {
    process.env.OPENCODE_CONFIG = join(dir, "elsewhere", "custom.json");
    assert.equal(opencodeConfigPath(), join(dir, "elsewhere", "custom.json"));
  });

  // Regression: OpenCode has no %APPDATA% branch, so writing there was a no-op.
  test("defaults to ~/.config/opencode/opencode.json on every platform, never %APPDATA%", () => {
    delete process.env.OPENCODE_CONFIG_DIR;
    process.env.APPDATA = join(dir, "Roaming");
    assert.equal(opencodeConfigPath(), join(homedir(), ".config", "opencode", "opencode.json"));
    assert.ok(!opencodeConfigPath().includes("AppData"));
  });

  test("refuses to rewrite a .jsonc that has content", () => {
    const jsonc = join(dir, "opencode.jsonc");
    writeFileSync(jsonc, '{\n  // keep me\n  "provider": {}\n}\n');
    process.env.OPENCODE_CONFIG = jsonc;
    assert.throws(() => saveOpencodeProvider(DEFAULT_BASE_URL), /\.jsonc file with existing content/);
    assert.match(readFileSync(jsonc, "utf8"), /keep me/);
  });

  test("a blank .jsonc is safe to write — valid JSON is valid JSONC", () => {
    const jsonc = join(dir, "opencode.jsonc");
    writeFileSync(jsonc, "   \n");
    process.env.OPENCODE_CONFIG = jsonc;
    saveOpencodeProvider(DEFAULT_BASE_URL);
    assert.ok(JSON.parse(readFileSync(jsonc, "utf8")).provider.haven);
  });
});

describe("saveOpencodeProvider", () => {
  test("creates the file with $schema and both provider entries", () => {
    const { path, existed, otherProviders } = saveOpencodeProvider(DEFAULT_BASE_URL);
    assert.equal(path, join(dir, "opencode.json"));
    assert.equal(existed, false);
    assert.deepEqual(otherProviders, []);

    const doc = read();
    assert.equal(doc.$schema, "https://opencode.ai/config.json");
    assert.equal(doc.provider.haven.npm, HAVEN_NPM_SPEC);
    // Literal check too, so a typo in the shared constant can't self-validate.
    assert.match(doc.provider.haven.npm, /^github:jan3dev\/haven-proxy#semver:\*$/);
    assert.equal(doc.provider.haven.name, "Haven");
    assert.equal(doc.provider["haven-local"].npm, "@ai-sdk/openai-compatible");
    assert.equal(
      doc.provider["haven-local"].options.baseURL,
      `http://127.0.0.1:${DEFAULT_PORT}/v1`,
    );
    for (const id of ["haven", "haven-local"]) {
      assert.equal(Object.keys(doc.provider[id].models).sort().join(), ids());
    }
  });

  test("writes a cost block (USD per 1M tokens) for every model", () => {
    saveOpencodeProvider(DEFAULT_BASE_URL);
    const doc = read();
    for (const id of ["haven", "haven-local"]) {
      for (const model of Object.values(doc.provider[id].models)) {
        assert.equal(typeof model.cost.input, "number");
        assert.equal(typeof model.cost.output, "number");
      }
    }
  });

  // Trust boundary: the key lives in ~/.haven-proxy/config.json (0600), nowhere else.
  test("never writes an API key into the OpenCode config", () => {
    saveOpencodeProvider(DEFAULT_BASE_URL);
    const raw = readFileSync(opencodeConfigPath(), "utf8");
    assert.ok(!raw.includes("apiKey"));
    assert.ok(!raw.includes("hvn1_"));
  });

  test("omits options.baseURL at the default origin, pins it otherwise", () => {
    saveOpencodeProvider(DEFAULT_BASE_URL);
    assert.equal(read().provider.haven.options, undefined);

    saveOpencodeProvider("https://staging.example.com/");
    assert.equal(
      read().provider.haven.options.baseURL,
      "https://staging.example.com/api/v1/haven",
    );
  });

  test("uses the given proxy port for the haven-local entry", () => {
    saveOpencodeProvider(DEFAULT_BASE_URL, { proxyPort: 4444 });
    assert.equal(read().provider["haven-local"].options.baseURL, "http://127.0.0.1:4444/v1");
  });

  test("preserves other providers, other top-level keys and an existing $schema", () => {
    write({
      $schema: "https://example.com/custom.json",
      theme: "tokyonight",
      provider: { openai: { models: { "gpt-4o": {} } } },
    });
    const { existed, otherProviders } = saveOpencodeProvider(DEFAULT_BASE_URL);
    assert.equal(existed, true);
    assert.deepEqual(otherProviders, ["openai"]);

    const doc = read();
    assert.equal(doc.$schema, "https://example.com/custom.json");
    assert.equal(doc.theme, "tokyonight");
    assert.ok(doc.provider.openai.models["gpt-4o"]);
    assert.ok(doc.provider.haven);
  });

  test("treats a blank existing file as empty instead of throwing", () => {
    writeFileSync(opencodeConfigPath(), "  \n\t");
    assert.doesNotThrow(() => saveOpencodeProvider(DEFAULT_BASE_URL));
    assert.ok(read().provider.haven);
  });

  test("reports the path when the existing file is malformed", () => {
    writeFileSync(opencodeConfigPath(), "{ not json");
    assert.throws(
      () => saveOpencodeProvider(DEFAULT_BASE_URL),
      (err) => err.message.includes(opencodeConfigPath()) && /not valid JSON/.test(err.message),
    );
  });
});

describe("ensureOpencodeProvider", () => {
  test("writes once, then reports no change", () => {
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL).changed, true);
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL).changed, false);
  });

  test("re-registers when an entry is missing", () => {
    saveOpencodeProvider(DEFAULT_BASE_URL);
    const doc = read();
    delete doc.provider["haven-local"];
    write(doc);

    assert.equal(opencodeProviderStatus(DEFAULT_BASE_URL).registered, false);
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL).changed, true);
    assert.ok(read().provider["haven-local"]);
  });

  test("re-registers when fetched costs differ from what's on disk", () => {
    saveOpencodeProvider(DEFAULT_BASE_URL);
    const catalog = catalogOf({ [MODEL_IDS[0]]: { input: 1.25, output: 5.25 } });

    assert.equal(opencodeProviderStatus(DEFAULT_BASE_URL, { catalog }).stale, true);
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, { catalog }).changed, true);
    const doc = read();
    for (const id of ["haven", "haven-local"]) {
      assert.deepEqual(doc.provider[id].models[MODEL_IDS[0]].cost, written({ input: 1.25, output: 5.25 }));
      assert.deepEqual(doc.provider[id].models[MODEL_IDS[1]].cost, written(MODELS[1].cost));
    }
    // Same catalog again → nothing to do.
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, { catalog }).changed, false);
  });

  test("a cached prompt rate is written, survives an offline refresh, and falls back to the input rate when the backend drops it", () => {
    const cost = { ...MODELS[0].cost, cache_read: 0.42 };
    const catalog = catalogOf({ [MODEL_IDS[0]]: cost });
    saveOpencodeProvider(DEFAULT_BASE_URL);

    assert.equal(opencodeProviderStatus(DEFAULT_BASE_URL, { catalog }).stale, true);
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, { catalog }).changed, true);
    for (const id of ["haven", "haven-local"]) {
      assert.deepEqual(read().provider[id].models[MODEL_IDS[0]].cost, cost);
    }

    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL).changed, false);
    assert.deepEqual(read().provider.haven.models[MODEL_IDS[0]].cost, cost);

    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, { catalog: catalogOf() }).changed, true);
    assert.deepEqual(read().provider.haven.models[MODEL_IDS[0]].cost, written(MODELS[0].cost));
  });

  test("a fetched price repairs a hand-edited cost", () => {
    saveOpencodeProvider(DEFAULT_BASE_URL);
    const doc = read();
    doc.provider.haven.models[MODEL_IDS[0]].cost = { input: 99, output: 99 };
    write(doc);

    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, { catalog: catalogOf() }).changed, true);
    assert.deepEqual(read().provider.haven.models[MODEL_IDS[0]].cost, written(MODELS[0].cost));
  });

  test("the fetched catalog decides the model list, not the built-in one", () => {
    saveOpencodeProvider(DEFAULT_BASE_URL);
    // The backend retired one model and shipped another we've never heard of.
    const catalog = [
      ...catalogOf().filter((m) => m.id !== MODEL_IDS[0]),
      { id: "newcomer-9b", name: "Newcomer 9B (Haven)", limit: DEFAULT_LIMIT, cost: { input: 2, output: 6 } },
    ];

    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, { catalog }).changed, true);
    const models = read().provider.haven.models;
    assert.equal(MODEL_IDS[0] in models, false, "a retired model must not stay registered");
    assert.deepEqual(models["newcomer-9b"], {
      name: "Newcomer 9B (Haven)",
      limit: DEFAULT_LIMIT,
      cost: { input: 2, output: 6, cache_read: 2 },
    });
  });

  test("without a fetched catalog, prices already on disk survive a re-ensure", () => {
    const catalog = catalogOf({ [MODEL_IDS[0]]: { input: 1.25, output: 5.25 } });
    const costs = { [MODEL_IDS[0]]: { input: 1.25, output: 5.25 } };
    saveOpencodeProvider(DEFAULT_BASE_URL, { catalog });

    // Offline refresh (no costs): the previously fetched price must not regress.
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL).changed, false);
    assert.deepEqual(read().provider.haven.models[MODEL_IDS[0]].cost, written(costs[MODEL_IDS[0]]));

    // A missing entry still gets repaired, and the price still survives the rewrite.
    const doc = read();
    delete doc.provider["haven-local"];
    write(doc);
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL).changed, true);
    assert.deepEqual(read().provider["haven-local"].models[MODEL_IDS[0]].cost, written(costs[MODEL_IDS[0]]));
  });

  test("an invalid on-disk cost falls back to the catalog default", () => {
    saveOpencodeProvider(DEFAULT_BASE_URL);
    const doc = read();
    doc.provider.haven.models[MODEL_IDS[0]].cost = { input: "1.25", output: 5.25 }; // string snuck in
    write(doc);

    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL).changed, true);
    assert.deepEqual(read().provider.haven.models[MODEL_IDS[0]].cost, written(MODELS[0].cost));
  });

  test("scrubs a plaintext key left by an older version", () => {
    write({
      provider: {
        haven: {
          npm: HAVEN_NPM_SPEC,
          options: { apiKey: "hvn1_leftover_key" },
          models: Object.fromEntries(MODEL_IDS.map((id) => [id, {}])),
        },
        "haven-local": {
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: `http://127.0.0.1:${DEFAULT_PORT}/v1` },
          models: Object.fromEntries(MODEL_IDS.map((id) => [id, {}])),
        },
      },
    });
    const status = opencodeProviderStatus(DEFAULT_BASE_URL);
    assert.equal(status.registered, true);
    assert.equal(status.stale, true); // the key alone makes it stale

    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL).changed, true);
    assert.ok(!readFileSync(opencodeConfigPath(), "utf8").includes("hvn1_"));
  });

  test("catalog metadata lands flat on the model entry; sunset_on never does", () => {
    const entry = {
      id: "kimi-k3",
      name: "Kimi K3 (Haven)",
      limit: { context: 200000, output: 65536 },
      cost: { input: 1.58, output: 5.51 },
      capabilities: { tool_call: true, attachment: false, reasoning: true },
      modalities: { input: ["text"], output: ["text"] },
      status: "deprecated",
      sunset_on: "2026-12-01",
    };
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, { catalog: [entry] }).changed, true);

    assert.deepEqual(read().provider.haven.models["kimi-k3"], {
      name: "Kimi K3 (Haven)",
      limit: { context: 200000, output: 65536 },
      cost: { input: 1.58, output: 5.51, cache_read: 1.58 },
      tool_call: true,
      attachment: false,
      reasoning: true,
      modalities: { input: ["text"], output: ["text"] },
      status: "deprecated",
    });
    assert.ok(!readFileSync(opencodeConfigPath(), "utf8").includes("sunset_on"));
    // Proves sameEntry converged on the wider entry — no rewrite-forever loop.
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, { catalog: [entry] }).changed, false);
  });

  test("a capability change from the backend counts as stale and is repaired", () => {
    const withCaps = (capabilities) =>
      catalogOf().map((m) => (m.id === MODEL_IDS[0] ? { ...m, capabilities } : m));
    saveOpencodeProvider(DEFAULT_BASE_URL, { catalog: withCaps({ tool_call: true }) });

    const updated = withCaps({ tool_call: true, reasoning: true });
    assert.equal(opencodeProviderStatus(DEFAULT_BASE_URL, { catalog: updated }).stale, true);
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, { catalog: updated }).changed, true);
    assert.equal(read().provider.haven.models[MODEL_IDS[0]].reasoning, true);
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, { catalog: updated }).changed, false);
  });

  test("re-registers when the pinned baseURL no longer matches", () => {
    saveOpencodeProvider("https://staging.example.com");
    assert.equal(ensureOpencodeProvider("https://staging.example.com").changed, false);
    assert.equal(ensureOpencodeProvider("https://other.example.com").changed, true);
    assert.equal(read().provider.haven.options.baseURL, "https://other.example.com/api/v1/haven");
  });
});

describe("removeOpencodeProvider", () => {
  test("removes both entries and keeps everything else", () => {
    write({ provider: { openai: { models: {} } }, theme: "tokyonight" });
    saveOpencodeProvider(DEFAULT_BASE_URL);

    const { removed } = removeOpencodeProvider();
    assert.equal(removed, true);
    const doc = read();
    assert.equal(doc.provider.haven, undefined);
    assert.equal(doc.provider["haven-local"], undefined);
    assert.ok(doc.provider.openai);
    assert.equal(doc.theme, "tokyonight");
  });

  test("drops an emptied provider block", () => {
    saveOpencodeProvider(DEFAULT_BASE_URL);
    removeOpencodeProvider();
    assert.equal("provider" in read(), false);
  });

  test("is a no-op when there is nothing of ours to remove", () => {
    assert.equal(removeOpencodeProvider().removed, false); // no file at all
    write({ provider: { openai: {} } });
    assert.equal(removeOpencodeProvider().removed, false);
  });
});

describe("default model", () => {
  const opts = { setDefaultModel: true };
  const desired = `haven-local/${DEFAULT_MODEL_ID}`;

  test("save with setDefaultModel writes model: haven-local/<preferred id>", () => {
    const { defaultModel, keptModel } = saveOpencodeProvider(DEFAULT_BASE_URL, opts);
    assert.equal(defaultModel, desired);
    assert.equal(keptModel, null);
    assert.equal(read().model, desired);
  });

  test("without the option, no model key is written", () => {
    saveOpencodeProvider(DEFAULT_BASE_URL);
    assert.equal("model" in read(), false);
  });

  test("the default is GLM-5.3", () => assert.equal(desired, "haven-local/glm-5-3"));

  test("keeps another Haven model the user picked", () => {
    write({ model: "haven/kimi-k3-1-pro" });
    const { defaultModel, keptModel } = saveOpencodeProvider(DEFAULT_BASE_URL, { ...opts, catalog: catalogOf() });
    assert.equal(defaultModel, null);
    assert.equal(keptModel, "haven/kimi-k3-1-pro");
    assert.equal(read().model, "haven/kimi-k3-1-pro");
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, { ...opts, catalog: catalogOf() }).changed, false);
  });

  test("replaces a Haven model only when a fetched catalog no longer lists it", () => {
    write({ model: "haven-local/retired-1b" });
    saveOpencodeProvider(DEFAULT_BASE_URL, opts); // offline: the built-in list proves nothing
    assert.equal(read().model, "haven-local/retired-1b");

    const online = { ...opts, catalog: catalogOf() };
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, online).changed, true);
    assert.equal(read().model, desired);
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, online).changed, false);
  });

  test("keepExisting: false replaces any model, then converges", () => {
    const overwrite = { ...opts, keepExisting: false };
    for (const model of ["anthropic/claude-sonnet-4-5", "haven/kimi-k3-1-pro"]) {
      write({ model });
      assert.equal(saveOpencodeProvider(DEFAULT_BASE_URL, overwrite).defaultModel, desired);
      assert.equal(read().model, desired);
      assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, overwrite).changed, false);
    }
  });

  test("never clobbers a third-party value the user set by hand", () => {
    write({ model: "anthropic/claude-sonnet-4-5" });
    const { defaultModel, keptModel } = saveOpencodeProvider(DEFAULT_BASE_URL, opts);
    assert.equal(defaultModel, null);
    assert.equal(keptModel, "anthropic/claude-sonnet-4-5");
    assert.equal(read().model, "anthropic/claude-sonnet-4-5");
  });

  test("a catalog without the preferred id falls back to its first model", () => {
    const catalog = [{ id: "newcomer-9b", name: "Newcomer 9B (Haven)", limit: DEFAULT_LIMIT, cost: { input: 2, output: 6 } }];
    saveOpencodeProvider(DEFAULT_BASE_URL, { ...opts, catalog });
    assert.equal(read().model, "haven-local/newcomer-9b");
  });

  // Regression guard for the rewrite loop: the staleness predicate must mirror
  // the write predicate, or a third-party model would stay "stale" forever.
  test("ensure converges when a third-party model stays untouched", () => {
    write({ model: "anthropic/claude-sonnet-4-5" });
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, opts).changed, true);
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, opts).changed, false);
    assert.equal(read().model, "anthropic/claude-sonnet-4-5");
  });

  test("the old automatic default moves once; picking it again sticks", () => {
    write({ model: "haven-local/gpt-oss-120b", theme: "tokyonight" });
    assert.equal(migrateOpencodeDefaultModel().migrated, true);
    assert.equal(read().model, desired);
    assert.equal(read().theme, "tokyonight");

    write({ model: "haven-local/gpt-oss-120b" });
    assert.equal(migrateOpencodeDefaultModel().migrated, false);
    assert.equal(read().model, "haven-local/gpt-oss-120b");
  });

  test("the migration leaves other models and an opted-out user alone, and keeps our own config", () => {
    write({ model: "haven/gpt-oss-120b" });
    assert.equal(migrateOpencodeDefaultModel().migrated, false);

    const own = { apiKey: "hvn1_test", opencodeDefaultModel: false };
    writeFileSync(process.env.HAVEN_CONFIG, JSON.stringify(own));
    write({ model: "haven-local/gpt-oss-120b" });
    assert.equal(migrateOpencodeDefaultModel().migrated, false);
    assert.equal(read().model, "haven-local/gpt-oss-120b");
    assert.deepEqual(JSON.parse(readFileSync(process.env.HAVEN_CONFIG, "utf8")), { ...own, opencodeDefaultMigrated: true });
  });

  test("a missing model key is stale with the option on, not stale with it off", () => {
    saveOpencodeProvider(DEFAULT_BASE_URL); // providers only
    assert.equal(opencodeProviderStatus(DEFAULT_BASE_URL, opts).stale, true);
    assert.equal(opencodeProviderStatus(DEFAULT_BASE_URL).stale, false);
  });

  test("removeOpencodeProvider strips a managed model, keeps a third-party one", () => {
    saveOpencodeProvider(DEFAULT_BASE_URL, opts);
    assert.equal(removeOpencodeProvider().removed, true);
    assert.equal("model" in read(), false);

    write({ model: "anthropic/claude-sonnet-4-5", provider: { haven: {}, "haven-local": {} } });
    removeOpencodeProvider();
    assert.equal(read().model, "anthropic/claude-sonnet-4-5");
  });

  test("removeOpencodeProvider reports removed when only the model key was ours", () => {
    write({ model: desired });
    assert.equal(removeOpencodeProvider().removed, true);
    assert.equal("model" in read(), false);
  });

  test("removeOpencodeDefaultModel removes only the model key", () => {
    saveOpencodeProvider(DEFAULT_BASE_URL, opts);
    assert.equal(removeOpencodeDefaultModel().removed, true);
    const doc = read();
    assert.equal("model" in doc, false);
    assert.ok(doc.provider.haven, "provider entries must survive");
  });

  test("removeOpencodeDefaultModel is a no-op on absent file, absent key, or third-party value", () => {
    assert.equal(removeOpencodeDefaultModel().removed, false); // no file
    write({ provider: { haven: {} } });
    assert.equal(removeOpencodeDefaultModel().removed, false); // no key
    write({ model: "anthropic/claude-sonnet-4-5" });
    assert.equal(removeOpencodeDefaultModel().removed, false); // not ours
    assert.equal(read().model, "anthropic/claude-sonnet-4-5");
  });

  test("opencodeSettingsStatus tells our default model from the user's", () => {
    assert.deepEqual(opencodeSettingsStatus().defaultModel, { state: "none" }); // no file
    saveOpencodeProvider(DEFAULT_BASE_URL, opts);
    assert.deepEqual(opencodeSettingsStatus().defaultModel, { state: "haven", value: desired });
    removeOpencodeDefaultModel();
    assert.deepEqual(opencodeSettingsStatus().defaultModel, { state: "none" });
    write({ model: "anthropic/claude-sonnet-4-5" });
    assert.deepEqual(opencodeSettingsStatus().defaultModel, { state: "other", value: "anthropic/claude-sonnet-4-5" });
  });

  // The tray app's "Replace" action: one write with keepExisting off, and only
  // for the setting the user asked about.
  test("a one-time replace takes the model, leaves the user's rules, and stays put", () => {
    const own = { action: "external_directory", resource: "~/reference/*", effect: "allow" };
    write({ model: "anthropic/claude-sonnet-4-5", permissions: [own] });
    saveOpencodeProvider(DEFAULT_BASE_URL, { setDefaultModel: true, keepExisting: false });
    assert.equal(read().model, desired);
    assert.deepEqual(read().permissions, [own]);
    const everyStart = { setDefaultModel: true, externalDirPrompt: true };
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, everyStart).changed, false);
  });

  test("defaultModelId prefers the constant, falls back to first, and an empty list writes no key", () => {
    assert.equal(defaultModelId(MODELS), DEFAULT_MODEL_ID);
    assert.equal(defaultModelId([{ id: "other" }]), "other");
    assert.equal(defaultModelId([]), undefined);
  });
});

describe("outside-folder prompt", () => {
  const opts = { externalDirPrompt: true };
  const rule = { action: "external_directory", resource: "*", effect: "ask" };
  const allowAll = { action: "*", resource: "*", effect: "allow" };

  test("save with externalDirPrompt writes the ask rule", () => {
    assert.equal(saveOpencodeProvider(DEFAULT_BASE_URL, opts).externalDirPrompt, "set");
    assert.deepEqual(read().permissions, [rule]);
  });

  test("without the option, no permissions key is written", () => {
    assert.equal(saveOpencodeProvider(DEFAULT_BASE_URL).externalDirPrompt, null);
    assert.equal("permissions" in read(), false);
  });

  // OpenCode uses the last matching rule, so ours must come after a broad allow.
  test("appends after the user's unrelated rules", () => {
    write({ permissions: [allowAll] });
    saveOpencodeProvider(DEFAULT_BASE_URL, opts);
    assert.deepEqual(read().permissions, [allowAll, rule]);
  });

  test("never adds next to the user's own external_directory rule", () => {
    const own = { action: "external_directory", resource: "~/reference/*", effect: "allow" };
    write({ permissions: [own] });
    assert.equal(saveOpencodeProvider(DEFAULT_BASE_URL, opts).externalDirPrompt, "kept");
    assert.deepEqual(read().permissions, [own]);
  });

  test("leaves a legacy permission object or a malformed permissions value alone", () => {
    write({ permission: { external_directory: "allow" } });
    assert.equal(saveOpencodeProvider(DEFAULT_BASE_URL, opts).externalDirPrompt, "kept");
    assert.equal("permissions" in read(), false);

    write({ permissions: "allow" });
    assert.equal(saveOpencodeProvider(DEFAULT_BASE_URL, opts).externalDirPrompt, "kept");
    assert.equal(read().permissions, "allow");
  });

  test("keepExisting: false replaces the user's own rules and the legacy setting, then converges", () => {
    const overwrite = { ...opts, keepExisting: false };
    write({
      permissions: [allowAll, { ...rule, resource: "~/reference/*", effect: "allow" }, { ...rule, effect: "deny" }],
      permission: { external_directory: "allow", bash: "ask" },
    });
    assert.equal(saveOpencodeProvider(DEFAULT_BASE_URL, overwrite).externalDirPrompt, "set");
    assert.deepEqual(read().permissions, [allowAll, rule]);
    assert.deepEqual(read().permission, { bash: "ask" });
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, overwrite).changed, false);

    write({ permissions: "allow" }); // malformed: still not ours to guess at
    assert.equal(saveOpencodeProvider(DEFAULT_BASE_URL, overwrite).externalDirPrompt, "kept");
    assert.equal(read().permissions, "allow");
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, overwrite).changed, false);
  });

  // Same rewrite-loop guard as the default model: status must mirror the write.
  test("ensure converges, both when the rule is added and when the user's stays", () => {
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, opts).changed, true);
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, opts).changed, false);
    assert.deepEqual(read().permissions, [rule]);

    write({ permissions: "allow" });
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, opts).changed, true);
    assert.equal(ensureOpencodeProvider(DEFAULT_BASE_URL, opts).changed, false);
  });

  test("a missing rule is stale with the option on, not stale with it off", () => {
    saveOpencodeProvider(DEFAULT_BASE_URL); // providers only
    assert.equal(opencodeProviderStatus(DEFAULT_BASE_URL, opts).stale, true);
    assert.equal(opencodeProviderStatus(DEFAULT_BASE_URL).stale, false);
  });

  test("removeOpencodeProvider strips our rule, keeps the user's rules", () => {
    write({ permissions: [allowAll] });
    saveOpencodeProvider(DEFAULT_BASE_URL, opts);
    assert.equal(removeOpencodeProvider().removed, true);
    assert.deepEqual(read().permissions, [allowAll]);

    write({ permissions: [rule] }); // only the rule is ours, no providers
    assert.equal(removeOpencodeProvider().removed, true);
    assert.equal("permissions" in read(), false);
  });

  test("removeOpencodeExternalDirPrompt removes only our rule", () => {
    saveOpencodeProvider(DEFAULT_BASE_URL, opts);
    assert.equal(removeOpencodeExternalDirPrompt().removed, true);
    const doc = read();
    assert.equal("permissions" in doc, false);
    assert.ok(doc.provider.haven, "provider entries must survive");
    assert.equal(removeOpencodeExternalDirPrompt().removed, false); // already gone
  });

  test("opencodeSettingsStatus tells our rule from the user's policy", () => {
    const state = () => opencodeSettingsStatus().externalDir;
    assert.equal(state(), "none"); // no file
    saveOpencodeProvider(DEFAULT_BASE_URL, opts);
    assert.equal(state(), "haven");
    write({ permissions: [{ ...rule, effect: "deny" }] });
    assert.equal(state(), "other"); // not our exact rule
    write({ permission: { external_directory: "allow" } });
    assert.equal(state(), "other"); // legacy syntax
    write({ permissions: "allow" });
    assert.equal(state(), "malformed");
  });

  test("opencodeSettingsStatus reports registration, and an unreadable file as an error", () => {
    assert.equal(opencodeSettingsStatus().registered, false);
    saveOpencodeProvider(DEFAULT_BASE_URL);
    assert.equal(opencodeSettingsStatus().registered, true);
    writeFileSync(opencodeConfigPath(), "{ not json");
    assert.match(opencodeSettingsStatus().error, /not valid JSON/);
  });
});

describe("opencodeShadowingConfigs", () => {
  const target = () => opencodeConfigPath();

  test("reports a global opencode.jsonc that also defines haven", () => {
    writeFileSync(join(dir, "opencode.jsonc"), '{ "provider": { "haven": {} } }');
    assert.deepEqual(opencodeShadowingConfigs(target(), { cwd: null }), [
      join(dir, "opencode.jsonc"),
    ]);
  });

  test("ignores a blank or haven-free opencode.jsonc", () => {
    writeFileSync(join(dir, "opencode.jsonc"), "");
    assert.deepEqual(opencodeShadowingConfigs(target(), { cwd: null }), []);
    writeFileSync(join(dir, "opencode.jsonc"), '{ "provider": { "openai": {} } }');
    assert.deepEqual(opencodeShadowingConfigs(target(), { cwd: null }), []);
  });

  test("never reports the target itself", () => {
    saveOpencodeProvider(DEFAULT_BASE_URL);
    assert.deepEqual(opencodeShadowingConfigs(target(), { cwd: null }), []);
  });

  test("finds a project config by walking up from cwd", () => {
    const nested = join(dir, "project", "src", "deep");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(dir, "project", "opencode.json"), '{ "provider": { "haven": {} } }');
    assert.deepEqual(opencodeShadowingConfigs(target(), { cwd: nested }), [
      join(dir, "project", "opencode.json"),
    ]);
  });

  test("finds a project config in a .opencode subdir", () => {
    const project = join(dir, "project2");
    mkdirSync(join(project, ".opencode"), { recursive: true });
    writeFileSync(join(project, ".opencode", "opencode.jsonc"), '{ "provider": { "haven": {} } }');
    assert.deepEqual(opencodeShadowingConfigs(target(), { cwd: project }), [
      join(project, ".opencode", "opencode.jsonc"),
    ]);
  });
});

describe("pruneLegacyOpencodeConfig", () => {
  const legacyPath = () => join(process.env.APPDATA, "opencode", "opencode.json");
  const writeLegacy = (doc) => {
    mkdirSync(join(process.env.APPDATA, "opencode"), { recursive: true });
    writeFileSync(legacyPath(), JSON.stringify(doc, null, 2));
  };

  beforeEach(() => {
    process.env.APPDATA = join(dir, "Roaming");
  });

  const win32Only = { skip: process.platform !== "win32" && "win32-only migration" };

  test("deletes the dead file when it held only our entries", win32Only, () => {
    writeLegacy({
      $schema: "https://opencode.ai/config.json",
      provider: { haven: { options: { apiKey: "hvn1_leftover_key" } } },
    });
    const { pruned } = pruneLegacyOpencodeConfig();
    assert.equal(pruned, true);
    assert.equal(existsSync(legacyPath()), false);
  });

  test("keeps the file but drops our entries when it holds another provider", win32Only, () => {
    writeLegacy({ provider: { haven: {}, "haven-local": {}, openai: { models: {} } } });
    assert.equal(pruneLegacyOpencodeConfig().pruned, true);

    const doc = JSON.parse(readFileSync(legacyPath(), "utf8"));
    assert.equal(doc.provider.haven, undefined);
    assert.equal(doc.provider["haven-local"], undefined);
    assert.ok(doc.provider.openai);
  });

  test("a managed model key counts as ours; a third-party one survives", win32Only, () => {
    writeLegacy({
      $schema: "https://opencode.ai/config.json",
      provider: { haven: {} },
      model: "haven-local/gpt-oss-120b",
    });
    assert.equal(pruneLegacyOpencodeConfig().pruned, true);
    assert.equal(existsSync(legacyPath()), false); // nothing but the schema stub was left

    writeLegacy({ provider: { haven: {} }, model: "anthropic/claude-sonnet-4-5" });
    assert.equal(pruneLegacyOpencodeConfig().pruned, true);
    const doc = JSON.parse(readFileSync(legacyPath(), "utf8"));
    assert.equal(doc.model, "anthropic/claude-sonnet-4-5");
    assert.equal("provider" in doc, false);
  });

  test("is a no-op when there is no legacy file or nothing of ours in it", win32Only, () => {
    assert.equal(pruneLegacyOpencodeConfig().pruned, false);
    writeLegacy({ provider: { openai: {} } });
    assert.equal(pruneLegacyOpencodeConfig().pruned, false);
    assert.equal(existsSync(legacyPath()), true);
  });
});
