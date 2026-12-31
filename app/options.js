// The options a user can turn off, with their wording. One source for the
// Settings window and the first-run screen. Pure (no imports), so `npm test`
// covers it. The Windows installer page (build/installer.nsh) cannot import
// this file and carries a copy of the labels: change both together.

export const OPTIONS = {
  registerOpencode: {
    label: "Add Haven to OpenCode",
    help: "Haven models show in OpenCode's model list.",
    default: true,
  },
  opencodeDefaultModel: {
    label: "Use Haven as OpenCode's default model",
    help: "New OpenCode sessions start with a Haven model. The proxy must be running.",
    default: true,
  },
  opencodeExternalDirPrompt: {
    label: "Ask before OpenCode leaves the session folder",
    help: "OpenCode asks before it touches files outside the session folder. This applies to all providers.",
    default: true,
  },
  launchAtLogin: {
    label: "Start Haven Proxy at sign-in",
    help: "The proxy is ready after each restart of the computer.",
    default: false,
  },
};

// Saved in ~/.haven-proxy/config.json. launchAtLogin is not: the OS holds it.
export const OPENCODE_KEYS = ["registerOpencode", "opencodeDefaultModel", "opencodeExternalDirPrompt"];

// The Windows installer asks these questions and seeds the answers. Where no
// installer did (macOS, Linux), the first-run screen asks instead. A config with
// any answer in it means the user already chose.
export const showInstallChoices = (cfg) => !cfg.apiKey && !OPENCODE_KEYS.some((key) => key in cfg);

// First-run rows: every option at its default.
export const installChoices = ({ launchAtLoginAvailable }) =>
  Object.entries(OPTIONS).map(([key, { label, help, default: checked }]) => ({
    key,
    label,
    help,
    checked,
    disabled: key === "launchAtLogin" && !launchAtLoginAvailable,
  }));

const note = (text, tone = "muted") => ({ text, tone });

// What opencode.json holds for one option (see opencodeSettingsStatus in
// src/config.js). A value of the user's own is never replaced silently: the row
// says so and offers a one-time replace.
function diskNote(key, status) {
  if (key === "registerOpencode") {
    return status.registered ? note("Added.", "ok") : note("Not in the OpenCode config yet.", "warn");
  }
  if (key === "opencodeDefaultModel") {
    const { state, value } = status.defaultModel;
    if (state === "haven") return note(`Default model: ${value}`, "ok");
    if (state === "other") return { ...note(`OpenCode keeps your default model: ${value}`, "warn"), canReplace: true };
    return note("No default model is set yet.", "warn");
  }
  switch (status.externalDir) {
    case "haven":     return note("The rule is active.", "ok");
    case "other":     return { ...note("OpenCode keeps your own external_directory rules.", "warn"), canReplace: true };
    case "malformed": return note("The permissions value in the OpenCode config is not a list. Haven does not change it.", "warn");
    default:          return note("The rule is not set yet.", "warn");
  }
}

// Settings rows for the OpenCode section. `checked` is the saved choice, and the
// note is the truth on disk, so a switch always does what the user set it to.
export function opencodeRows(cfg, status) {
  const hasKey = Boolean(cfg.apiKey);
  const registered = cfg.registerOpencode !== false;
  return OPENCODE_KEYS.map((key) => {
    const checked = cfg[key] !== false;
    // The two extras belong to the registration and do nothing without it.
    const active = hasKey && (key === "registerOpencode" || registered);
    const { canReplace = false, ...diskState } = active && checked && !status.error ? diskNote(key, status) : {};
    return {
      key,
      label: OPTIONS[key].label,
      help: OPTIONS[key].help,
      checked,
      disabled: !active,
      note: diskState.text ? diskState : null,
      canReplace,
    };
  });
}
