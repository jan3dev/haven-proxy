// Tests for the tray app's pure view logic (app/tray-view.js, app/options.js) —
// `npm test`. These modules import nothing, so no Electron and no network.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { balanceLine, iconVariant, localURL, menuTemplate, statusLine, tooltip } from "../app/tray-view.js";
import { OPTIONS, OPENCODE_KEYS, installChoices, opencodeRows, showInstallChoices } from "../app/options.js";

const view = (over = {}) => ({
  appLabel: "Haven Proxy v1.2.3",
  port: 3301,
  hasKey: true,
  proxy: { state: "running", error: "" },
  balance: { status: "ok", text: "$12.40" },
  warning: "",
  ...over,
});
const stopped = { proxy: { state: "stopped", error: "" } };
const external = { proxy: { state: "external", error: "" } };
const failed = { proxy: { state: "error", error: "boom" } };

describe("tray status text", () => {
  test("statusLine names each proxy state", () => {
    assert.equal(statusLine(view()), "Running on 127.0.0.1:3301");
    assert.equal(statusLine(view(external)), "Running (CLI instance on port 3301)");
    assert.equal(statusLine(view(failed)), "Error: boom");
    assert.equal(statusLine(view(stopped)), "Stopped");
  });

  test("balanceLine shows the balance, or why there is none", () => {
    const line = (status, text = "") => balanceLine(view({ balance: { status, text } }));
    assert.equal(line("ok", "$12.40"), "Balance: $12.40");
    assert.equal(line("ok", "no limit"), "Balance: no limit");
    assert.equal(line("empty"), "Balance: $0.00 (top up to send requests)");
    assert.equal(line("invalid_key"), "API key is not valid");
    assert.equal(line("unreachable"), "Balance: Not available");
    assert.equal(line("pending"), "Balance: Checking…");
    assert.equal(balanceLine(view({ hasKey: false })), "No API key");
  });

  test("tooltip joins version, status and balance, within the Windows limit", () => {
    assert.equal(tooltip(view()), "Haven Proxy v1.2.3\nRunning on 127.0.0.1:3301 · Balance: $12.40");
    const long = tooltip(view({ proxy: { state: "error", error: "x".repeat(300) } }));
    assert.equal(long.length, 120);
    assert.ok(long.endsWith("…"));
  });
});

describe("tray icon", () => {
  test("running and a CLI instance are full strength, stopped is dimmed", () => {
    assert.equal(iconVariant(view()), "running");
    assert.equal(iconVariant(view(external)), "running");
    assert.equal(iconVariant(view(stopped)), "stopped");
  });

  test("an error, an invalid key and an empty balance ask for attention", () => {
    assert.equal(iconVariant(view(failed)), "attention");
    assert.equal(iconVariant(view({ balance: { status: "invalid_key", text: "" } })), "attention");
    assert.equal(iconVariant(view({ balance: { status: "empty", text: "$0.00" } })), "attention");
  });

  test("an unreachable backend or a missing key is not an alarm", () => {
    assert.equal(iconVariant(view({ balance: { status: "unreachable", text: "" } })), "running");
    // A stale balance from an earlier key must not count once the key is gone.
    assert.equal(iconVariant(view({ ...stopped, hasKey: false, balance: { status: "empty", text: "" } })), "stopped");
  });
});

describe("tray menu", () => {
  const actions = Object.fromEntries(
    ["startProxy", "stopProxy", "copyLocalURL", "openSettings", "openLogs", "quit"].map((name) => [name, () => name]),
  );
  const labels = (v) => menuTemplate(v, actions).map((item) => item.label ?? "---");
  const item = (v, label) => menuTemplate(v, actions).find((entry) => entry.label === label);

  test("is short: status rows, then actions", () => {
    assert.deepEqual(labels(view()), [
      "Haven Proxy v1.2.3",
      "Running on 127.0.0.1:3301",
      "Balance: $12.40",
      "---",
      "Stop proxy",
      "Copy local URL",
      "---",
      "Settings…",
      "Open logs",
      "Quit Haven Proxy",
    ]);
  });

  test("status rows are not clickable, and every action has a handler", () => {
    const template = menuTemplate(view({ warning: "OpenCode config overridden by x" }), actions);
    for (const entry of template.slice(0, 4)) assert.equal(entry.enabled, false);
    assert.equal(template[3].label, "OpenCode config overridden by x");
    for (const entry of template.filter((e) => e.type !== "separator" && e.enabled !== false)) {
      assert.equal(typeof entry.click, "function", entry.label);
    }
  });

  test("the proxy item starts or stops, and is off without a key or with a CLI instance", () => {
    assert.equal(item(view(), "Stop proxy").click(), "stopProxy");
    assert.equal(item(view(stopped), "Start proxy").click(), "startProxy");
    assert.equal(item(view(failed), "Start proxy").enabled, true); // retry after an error
    assert.equal(item(view(external), "Start proxy").enabled, false);
    assert.equal(item(view({ ...stopped, hasKey: false }), "Start proxy").enabled, false);
  });

  test("localURL is the OpenAI-compatible base URL", () => {
    assert.equal(localURL(3301), "http://127.0.0.1:3301/v1");
  });
});

describe("options", () => {
  const onDisk = (over = {}) => ({
    path: "/x/opencode.json",
    registered: true,
    defaultModel: { state: "haven", value: "haven-local/glm-5-3" },
    externalDir: "haven",
    ...over,
  });
  const rows = (cfg, status = onDisk()) =>
    Object.fromEntries(opencodeRows({ apiKey: "k", ...cfg }, status).map((row) => [row.key, row]));

  test("defaults: the OpenCode options are on, start at sign-in is off", () => {
    for (const key of OPENCODE_KEYS) assert.equal(OPTIONS[key].default, true, key);
    assert.equal(OPTIONS.launchAtLogin.default, false);
    const choices = installChoices({ launchAtLoginAvailable: true });
    assert.deepEqual(choices.map((c) => [c.key, c.checked]), [
      ["registerOpencode", true],
      ["opencodeDefaultModel", true],
      ["opencodeExternalDirPrompt", true],
      ["launchAtLogin", false],
    ]);
    assert.equal(installChoices({ launchAtLoginAvailable: false }).at(-1).disabled, true);
  });

  test("the first-run screen asks only when no installer or user chose yet", () => {
    assert.equal(showInstallChoices({ apiKey: "" }), true);
    assert.equal(showInstallChoices({ apiKey: "", registerOpencode: false }), false); // installer seed
    assert.equal(showInstallChoices({ apiKey: "k" }), false); // a CLI login came first
  });

  test("a switch shows the saved choice, and the note shows what is on disk", () => {
    const all = rows({});
    assert.deepEqual(Object.values(all).map((r) => r.checked), [true, true, true]);
    assert.deepEqual(all.registerOpencode.note, { text: "Added.", tone: "ok" });
    assert.equal(all.opencodeDefaultModel.note.text, "Default model: haven-local/glm-5-3");
    assert.equal(all.opencodeExternalDirPrompt.note.tone, "ok");
    assert.equal(Object.values(all).some((r) => r.canReplace || r.disabled), false);
  });

  test("a value of the user's own stays, with a one-time replace on offer", () => {
    const all = rows({}, onDisk({ defaultModel: { state: "other", value: "anthropic/claude" }, externalDir: "other" }));
    assert.equal(all.opencodeDefaultModel.checked, true);
    assert.match(all.opencodeDefaultModel.note.text, /keeps your default model: anthropic\/claude/);
    assert.equal(all.opencodeDefaultModel.canReplace, true);
    assert.equal(all.opencodeExternalDirPrompt.canReplace, true);
    assert.equal(all.registerOpencode.canReplace, false);
  });

  test("a malformed permissions value is explained, never replaced", () => {
    const row = rows({}, onDisk({ externalDir: "malformed" })).opencodeExternalDirPrompt;
    assert.match(row.note.text, /not a list/);
    assert.equal(row.canReplace, false);
  });

  test("an option that is off shows no disk note and no replace", () => {
    const own = onDisk({ defaultModel: { state: "other", value: "anthropic/claude" } });
    const row = rows({ opencodeDefaultModel: false }, own).opencodeDefaultModel;
    assert.equal(row.checked, false);
    assert.equal(row.note, null);
    assert.equal(row.canReplace, false);
  });

  test("the extras are disabled without the registration, and all without a key", () => {
    const off = rows({ registerOpencode: false });
    assert.equal(off.registerOpencode.disabled, false);
    assert.equal(off.opencodeDefaultModel.disabled, true);
    assert.equal(off.opencodeExternalDirPrompt.disabled, true);
    assert.equal(off.opencodeDefaultModel.note, null);
    assert.equal(Object.values(rows({ apiKey: "" })).every((r) => r.disabled), true);
  });

  test("an unreadable OpenCode config shows no notes (the window shows the error)", () => {
    const all = rows({}, { path: "/x/opencode.json", error: "not valid JSON" });
    assert.equal(Object.values(all).every((r) => r.note === null && !r.canReplace), true);
  });
});
