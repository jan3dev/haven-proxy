// Renderer for the Settings window. It only draws the state that the main
// process sends (settings-window.js) and reports clicks back: all wording,
// redaction and decisions stay in the main process.
const $ = (id) => document.getElementById(id);

const keyInput = $("key");
const baseUrlInput = $("base-url");
const saveButton = $("save");
const cancelButton = $("cancel");
const accountStatus = $("account-status");
const message = $("message");

let state = null;
// Sticky across a re-submit: once the key replacement is confirmed, a later
// "Save anyway" for an invalid key must not ask about it again.
let confirmReplace = false;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// The result of an action outside the account form (a switch, a button).
function showMessage(text = "", tone = "error") {
  message.textContent = text;
  message.className = `banner ${tone}`;
  message.hidden = !text;
}

// --- option rows (OpenCode, General, first-run choices) ---------------------

function optionRow(row, { onToggle, onReplace } = {}) {
  const id = `option-${row.key}`;
  const input = el("input", { type: "checkbox", id, checked: row.checked, disabled: row.disabled });
  input.setAttribute("role", "switch");
  input.dataset.key = row.key;
  if (onToggle) input.addEventListener("change", () => onToggle(row, input));

  const text = el(
    "div",
    { className: "row-text" },
    el("label", { className: "row-label", htmlFor: id }, row.label),
    el("p", { className: "help" }, row.help),
  );
  if (row.note) {
    const note = el("p", { className: `note ${row.note.tone}` }, row.note.text);
    if (row.canReplace) {
      const replace = el("button", { type: "button", className: "link" }, "Replace with Haven's");
      replace.addEventListener("click", () => onReplace(row, replace));
      note.append(replace);
    }
    text.append(note);
  }
  return el("div", { className: row.disabled ? "row disabled" : "row" }, text, input);
}

// A switch applies at once. On failure the next render puts it back, so the
// switch never shows a choice that was not saved.
async function toggleOption(row, input) {
  input.disabled = true;
  showMessage();
  const result = await window.haven.setOption(row.key, input.checked);
  if (!result.ok) showMessage(result.error);
  else if (result.warning) showMessage(result.warning, "warn");
  render(await window.haven.getState());
}

async function replaceOption(row, button) {
  button.disabled = true;
  showMessage();
  const result = await window.haven.replaceWithHaven(row.key);
  if (!result.ok && result.error) showMessage(result.error);
  render(await window.haven.getState());
}

const optionHandlers = { onToggle: toggleOption, onReplace: replaceOption };

// --- render ----------------------------------------------------------------

function render(next) {
  const first = state === null;
  state = next;
  document.body.classList.toggle("first-run", state.firstRun);

  const pill = $("proxy-pill");
  pill.textContent = state.pill.text;
  pill.className = `pill ${state.pill.tone}`;

  // Account
  $("welcome").hidden = !state.firstRun;
  $("key-current").textContent = state.account.redactedKey ?? "";
  $("balance").textContent = state.account.balance.text;
  $("balance").className = state.account.balance.tone;
  $("key-label").textContent = state.firstRun ? "API key" : "New API key";
  // Only on the first draw: a later push must not overwrite what the user types.
  if (first) baseUrlInput.value = state.account.baseURL;
  const choiceRows = $("choice-rows");
  $("choices").hidden = !state.choices;
  if (state.choices && !choiceRows.children.length) {
    choiceRows.replaceChildren(...state.choices.map((row) => optionRow(row)));
  }

  // OpenCode
  $("opencode-problem").textContent = state.opencode.problem ?? "";
  $("opencode-problem").hidden = !state.opencode.problem;
  $("opencode-rows").replaceChildren(...state.opencode.rows.map((row) => optionRow(row, optionHandlers)));
  $("opencode-path").textContent = state.opencode.path;

  // General
  $("proxy-status").textContent = state.proxy.status;
  const toggle = $("proxy-toggle");
  toggle.textContent = state.proxy.running ? "Stop" : "Start";
  toggle.disabled = !state.proxy.canToggle;
  toggle.dataset.action = state.proxy.running ? "stopProxy" : "startProxy";
  $("local-url").textContent = state.proxy.localURL;
  $("general-rows").replaceChildren(...state.general.rows.map((row) => optionRow(row, optionHandlers)));
  $("version").textContent = state.version;
  $("log-path").textContent = state.general.logPath;
  $("config-path").textContent = state.general.configPath;
}

// --- tabs --------------------------------------------------------------------

for (const tab of document.querySelectorAll("#tabs [role=tab]")) {
  tab.addEventListener("click", () => {
    for (const other of document.querySelectorAll("#tabs [role=tab]")) {
      const selected = other === tab;
      other.setAttribute("aria-selected", String(selected));
      $(`tab-${other.dataset.tab}`).hidden = !selected;
    }
    showMessage();
  });
}

// --- plain buttons -----------------------------------------------------------

document.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  showMessage();
  const result = await window.haven.action(button.dataset.action);
  if (result?.error) showMessage(result.error);
});

$("copy-url").addEventListener("click", async (event) => {
  await window.haven.action("copyLocalURL");
  const button = event.currentTarget;
  button.textContent = "Copied";
  setTimeout(() => (button.textContent = "Copy"), 1500);
});

$("reset-url").addEventListener("click", () => {
  baseUrlInput.value = state.account.defaultBaseURL;
});

// --- account form ------------------------------------------------------------

function monospace(text) {
  return el("code", {}, text);
}

function describeResult(result) {
  if (result.warning) return result.warning;
  if (result.balance !== null) return `Saved. Balance: ${result.balance}.`;
  if (result.emptyBalance) return "Saved. The balance is $0.00: top up before you send requests.";
  return "Saved.";
}

// Idle, or waiting on a deliberate second click. `next` is what that click does.
function setPrompt({ label, next } = {}) {
  saveButton.textContent = label || (state?.firstRun ? "Save and start" : "Save and verify");
  saveButton.disabled = false;
  cancelButton.hidden = !next;
  saveButton.onclick = (event) => {
    event.preventDefault();
    (next || submit)();
  };
}

function setAccountStatus(tone, ...content) {
  accountStatus.className = `status ${tone}`;
  accountStatus.replaceChildren(...content);
}

// First-run choices travel with the key, so they apply in the same save.
function readChoices() {
  if (!state.choices) return undefined;
  const choices = {};
  for (const input of document.querySelectorAll("#choice-rows input")) choices[input.dataset.key] = input.checked;
  return choices;
}

async function submit(opts = {}) {
  const wasFirstRun = state.firstRun;
  saveButton.disabled = true;
  cancelButton.hidden = true;
  setAccountStatus("", "Verifying…");
  const result = await window.haven.saveAccount({
    apiKey: keyInput.value,
    baseURL: baseUrlInput.value,
    choices: readChoices(),
    confirmReplace,
    force: Boolean(opts.force),
  });

  if (result.confirm) {
    // Nodes, not innerHTML: the redacted keys are user input.
    setAccountStatus(
      "warn",
      "Replace the saved key ",
      monospace(result.confirm.from),
      " with ",
      monospace(result.confirm.to),
      "?",
    );
    setPrompt({ label: "Replace", next: () => { confirmReplace = true; return submit(opts); } });
    return;
  }
  if (!result.ok) {
    setAccountStatus("error", result.error);
    setPrompt(result.canForce ? { label: "Save anyway", next: () => submit({ force: true }) } : {});
    return;
  }
  setAccountStatus(result.warning ? "warn" : "ok", describeResult(result));
  keyInput.value = "";
  confirmReplace = false;
  render(await window.haven.getState());
  baseUrlInput.value = state.account.baseURL;
  setPrompt();
  // After the first key the app goes to the background; later saves stay open.
  if (wasFirstRun && !state.firstRun) setTimeout(() => window.haven.action("close"), 1800);
}

cancelButton.addEventListener("click", () => {
  confirmReplace = false;
  setAccountStatus("");
  setPrompt();
});

// The window follows the height of the page (see settings-window.js).
new ResizeObserver(() => window.haven.reportHeight(Math.ceil(document.body.offsetHeight))).observe(document.body);

window.haven.onState(render);
window.haven.getState().then((first) => {
  render(first);
  setPrompt();
  if (state.firstRun) keyInput.focus();
});
