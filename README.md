# haven-proxy

Use the **Haven** API from **OpenCode** and any other OpenAI-compatible client without weakening
Haven's privacy model: prompts are end-to-end encrypted to the inference enclave, and the
encryption happens on your machine. Under the hood it's an in-process OpenCode / AI SDK provider
plus a localhost HTTP proxy for baseURL-only tools, sharing one relay core — details in
[Why this exists](#why-this-exists).

## Getting started

Everything below needs a Haven API key (`hvn1_…`) with a positive balance — see
[Get a key and fund it](#get-a-key-and-fund-it).

### Desktop app (easiest)

Download the installer for your OS from [Releases](../../releases) —
`HavenProxy-Setup-<version>.exe`, `HavenProxy-<version>.dmg` or `HavenProxy-<version>.AppImage` —
and run it. First run asks for your `hvn1_…` key, and with the default **Register with OpenCode**
setting left on, that's it: start `opencode` and pick any `haven/…` model. More in
[Desktop app](#desktop-app).

### Standalone executable

Download the single-file binary for your platform from [Releases](../../releases) — no Node
required — then:

```bash
./haven-proxy-win-x64.exe login        # paste your key once — also registers the OpenCode providers
./haven-proxy-win-x64.exe start        # optional: background HTTP proxy for baseURL-only tools
./haven-proxy-win-x64.exe startup on   # optional: start at login (Windows)
```

More in [Standalone executable (no Node required)](#standalone-executable-no-node-required).

### From the repository

Needs Node — see [Requirements](#requirements).

```bash
git clone https://github.com/jan3dev/haven-proxy && cd haven-proxy
npm install
node src/index.js login    # save your key + register the OpenCode providers
npm start                  # run the HTTP proxy in the foreground
```

Prefer a `.env` file instead of `login`? `cp .env.example .env` and edit — see
[Configuration](#configuration).

## Get a key and fund it

```bash
# 1. Create a payment request for a new key (choose asset: LBTC or USDt, and usd_amount):
curl -X POST https://ankara.aquabtc.com/api/v1/haven/purchase/ \
  -H "Content-Type: application/json" \
  -d '{"asset":"LBTC","usd_amount":"5.00"}'

# 2. Sign the returned Liquid tx in AQUA, then submit it to mint the key (shown once):
curl -X POST https://ankara.aquabtc.com/api/v1/haven/purchase/submit/ \
  -H "Content-Type: application/json" \
  -d '{"raw_tx":"<signed-hex>"}'

# Check balance:
curl https://ankara.aquabtc.com/api/v1/haven/account/ -H "X-Api-Key: hvn1_…"
```

Top-ups for an existing key use the same Liquid payment flow (`POST /api/v1/haven/topup/` → sign → `POST /api/v1/haven/topup/submit/`).
For local testing, credit `HavenProfile.usd_balance` directly via the Django admin/shell.

## Desktop app

`app/` contains an Electron tray app for people who don't want a CLI at all: it runs the same
proxy in-process and puts an icon in the system tray — no terminal, no console window, ever.

- **First run** asks for your `hvn1_…` key, verifies it, and stores it in the same
  `~/.haven-proxy/config.json` the CLI uses (and registers the OpenCode provider, like
  `haven-proxy login`).
- **Tray menu** is short: status and balance, Start/Stop proxy, **Copy local URL** (for tools
  that take a base URL), Settings, Open logs, Quit. The tooltip shows the status and the balance,
  and the icon gets a dot when you must act (an error, an invalid key, or a $0 balance).
- **Settings** holds every option, in three tabs:
  - **Account** saves the key and the backend origin as one unit, and verifies the key against
    the backend shown in the window. Leave the key box blank to keep the stored one. Replacing a
    stored key asks first, and a key the backend rejects can still be saved with a second,
    deliberate click.
  - **OpenCode** has one switch each for the provider entries, the default model and the
    outside-folder prompt. A switch applies at once and persists. Each one shows what is in your
    OpenCode config now. If a value there is your own, it stays, and **Replace with Haven's**
    writes Haven's value over it one time.
  - **General** has **Start Haven Proxy at sign-in** (off by default), Start/Stop, and the paths
    of the log and settings files.
- **OpenCode doesn't need the proxy running**: `haven/…` models relay in-process, so they work
  with the app closed. The tray proxy exists for baseURL-only tools (`haven-local/…`, Cline,
  Aider, Continue, …).
- **You choose the options at install time.** The Windows installer has a page with the three
  OpenCode options (on by default) and start at sign-in (off by default). macOS and Linux have no
  installer page, so there the first-run screen asks the same questions. All of them can be
  changed later in Settings.
- If a CLI-started proxy already owns port 3301, the app shows "Running (CLI instance)" instead
  of fighting for the port.
- Starting the app a second time opens the Settings window.
- Installers per OS are built by CI (`HavenProxy-Setup-*.exe`, `HavenProxy-*.dmg`,
  `HavenProxy-*.AppImage`) — unsigned for now, same SmartScreen/Gatekeeper caveats as the
  [standalone executable](#standalone-executable-no-node-required).

Develop/build locally:

```bash
npm ci                # root deps first (app symlinks this package)
cd app && npm install
npm start             # dev run (tray icon, console attached — packaged builds have none)
npm run dist          # → app/dist/HavenProxy-Setup-<version>.exe (or .dmg / .AppImage)
```

`npm run dist` esbuilds `app/main.js` into `app/.bundle` and packages that directory, so run it via
the script rather than calling `electron-builder` directly. Icons (`app/build/icon.ico` for the
Windows executable and installer, `app/build/icon.png` as the mac/Linux master, and the tray glyphs
in `app/tray-icons.generated.js`) are checked in; rebuild them from `app/build/haven-logomark.svg`
with `node scripts/make-icons.mjs` after the artwork changes. To keep the installer down the build
ships only the `en-US` Chromium locale and drops Chromium's 20MB bundled `LICENSES.chromium.html`.
The app embeds [Electron](https://github.com/electron/electron) (MIT) and Chromium (BSD-3-Clause);
Electron's `LICENSE` still ships with it, and Chromium's full third-party notices are the ones
listed at `chrome://credits` in any Chromium build and included in the upstream
[Electron release archives](https://github.com/electron/electron/releases).

Don't enable both the app's "Start Haven Proxy at sign-in" and the CLI's `haven-proxy startup on`
— they'd race for the port at login (the app warns about this).

## Use with OpenCode (recommended — no daemon)

OpenCode loads a custom provider package in-process, so it can run the encryption itself with **no
proxy process**. This package's provider export (`createHaven`) is an `@ai-sdk/openai-compatible`
provider whose HTTP layer is a custom `fetch` that does the Haven relay (attest + HPKE-encrypt +
decrypt) locally and injects `X-Api-Key` itself.

Run `haven-proxy login` once — it saves your key to `~/.haven-proxy/config.json` (mode 0600),
registers the Haven providers in your global OpenCode config, and sets OpenCode's default model
to `haven-local/glm-5-3` (see "Default model" below — opt out with `--no-default-model`).
No env var, no manual JSON editing. Restart OpenCode and it's ready in any directory.

OpenCode's global config lives at **`~/.config/opencode/opencode.json` on every platform** — on
Windows that is `C:\Users\<you>\.config\opencode\opencode.json`, *not* `%APPDATA%`. `$OPENCODE_CONFIG`,
`$OPENCODE_CONFIG_DIR` and `$XDG_CONFIG_HOME` are honored if you've set them.

`haven-proxy logout` reverses both: removes the saved key and removes the provider entries
(including the default model, when it points at a Haven provider, and the outside-folder rule
described below).

Two entries get written, because there are two ways to reach Haven:

| Provider | How it works | Needs a running proxy? |
| --- | --- | --- |
| `haven/…` | in-process — OpenCode loads this package and relays itself | no |
| `haven-local/…` | plain HTTP to the bundled localhost proxy on `127.0.0.1:3301` | yes (`haven-proxy start` or the tray app) |

Pass `--port` to `login` if you run the proxy somewhere other than 3301.

**Default model.** By default, `login` (and the tray app) also sets OpenCode's top-level `model`
to `haven-local/glm-5-3` — **this changes OpenCode's default model**. Why: the local proxy
keeps the enclave attestation warm across sessions, so the first prompt is fast; the in-process
`haven/…` path re-attests on the first prompt of every OpenCode session. Notes:

- It assumes the proxy is running (`haven-proxy startup on`, or the tray app's start at sign-in).
  Without it, the default model fails to connect — `haven/…` models still work.
- A default you already have is kept, also a Haven one. Two exceptions: a Haven model that the
  backend no longer serves is replaced, and `haven-local/gpt-oss-120b` (the default that earlier
  releases wrote) moves to GLM-5.3 once. If you set it back after that, it stays.
- GLM-5.3 costs more per token than GPT-OSS 120B; see the prices below.
- To put Haven's default over a default model of your own, use **Replace with Haven's** in the
  tray app's Settings. It writes one time, so a model you pick later stays.
- Opt out with `haven-proxy login --no-default-model`, the switch in the tray app's Settings, or
  the installer checkbox; `--default-model` re-enables it.
- OpenCode remembers the last-used model per project, so the default only applies to fresh
  sessions/projects.

**Outside-folder prompt.** OpenCode lets a session read and change files outside the folder you
started it in. By default, `login` (and the tray app) adds one rule to the top-level `permissions`
list, so OpenCode asks you first:

```json
{ "permissions": [{ "action": "external_directory", "resource": "*", "effect": "ask" }] }
```

- **The rule applies to every OpenCode provider, not only Haven** — it is a global OpenCode setting.
- It is a prompt, not a sandbox. OpenCode finds the paths in a shell command on a best-effort basis.
- It uses OpenCode's current `permissions` syntax; an old OpenCode release may not read it.
- If your config already has an `external_directory` rule (or the legacy `permission` object sets
  one), yours stays and nothing is added. **Replace with Haven's** in the tray app's Settings
  replaces it one time.
- Opt out with `haven-proxy login --no-external-dir-prompt`, the switch in the tray app's Settings,
  or the installer checkbox; `--external-dir-prompt` re-enables it.

**Manual setup** (if you prefer to manage `opencode.json` yourself, e.g. in a project file):

```json
{
  "model": "haven/glm-5-3",
  "permissions": [{ "action": "external_directory", "resource": "*", "effect": "ask" }],
  "provider": {
    "haven": {
      "npm": "github:jan3dev/haven-proxy#semver:*",
      "name": "Haven",
      "models": {
        "gpt-oss-120b": { "name": "GPT-OSS 120B (Haven)", "limit": { "context": 131072, "output": 32768 }, "cost": { "input": 0.16, "output": 0.63 } },
        "gpt-oss-safeguard-120b": { "name": "GPT-OSS Safeguard 120B (Haven)", "limit": { "context": 131072, "output": 32768 }, "cost": { "input": 0.16, "output": 0.63 } },
        "kimi-k3-1-pro": { "name": "Kimi K3.1 Pro (Haven)", "limit": { "context": 262144, "output": 65536 }, "cost": { "input": 4.20, "output": 21.00 } },
        "glm-5-3": { "name": "GLM-5.3 (Haven)", "limit": { "context": 1048576, "output": 65536 }, "cost": { "input": 1.89, "output": 6.04 } },
        "gemma4-31b": { "name": "Gemma 4 31B (Haven)", "limit": { "context": 262144, "output": 32768 }, "cost": { "input": 0.42, "output": 1.05 } },
        "llama3-3-70b": { "name": "Llama 3.3 70B (Haven)", "limit": { "context": 131072, "output": 32768 }, "cost": { "input": 1.84, "output": 2.89 } },
        "deepseek-v4-1-flash": { "name": "DeepSeek V4.1 Flash (Haven)", "limit": { "context": 1048576, "output": 65536 }, "cost": { "input": 0.63, "output": 1.52 } }
      }
    }
  }
}
```

- `npm` is how OpenCode resolves the package — it uses the same specifiers as `npm install`.
`"github:jan3dev/haven-proxy#semver:*"` installs the latest release tag directly from the
public GitHub repo (no npm publish needed).
- `options.baseURL` is optional — defaults to `https://ankara.aquabtc.com/api/v1/haven`. Override
only for staging or local dev.
- `options.apiKey` is deliberately **absent**: the provider resolves your `hvn1_…` key from the
`HAVEN_API_KEY` env var, then from `~/.haven-proxy/config.json`, so the key never lands in a config
file you share or commit. Set it explicitly only if you want a different key per project.

Restart OpenCode after editing, then pick the `haven-local/glm-5-3` model (or `haven/glm-5-3`
for the proxy-less path).

> If a project-level `opencode.json` (or a global `opencode.jsonc`) also defines a `haven` provider,
> it overrides the global entry — OpenCode merges `config.json` → `opencode.json` → `opencode.jsonc`,
> then project configs found walking up from the cwd. `haven-proxy login` warns when it spots one.

> **The model list above is a snapshot, not the source of truth.** Models get retired, and a
> request for one that no longer exists fails. The live list is whatever
> `GET https://ankara.aquabtc.com/api/v1/haven/pricing/` returns — the backend publishes only
> what it can actually serve. `haven-proxy login` (and the tray app on startup) fetches it and
> writes the current models *and* prices into your config, so re-run `login` (or restart the tray
> app) to pick up a retirement or a price change.

> `limit`, the capability flags and `cost` follow the same rule: whatever the backend publishes
> on the pricing endpoint wins, the built-in values only fill the gaps, and a conservative default
> limit is the last resort. So a new model — or a corrected context window — arrives on the next
> `login`/restart without editing this file. `cost` is USD per 1M tokens and drives OpenCode's
> session cost display. `cost.cache_read` is the rate for the cached part of a prompt:
> the cached prompt rate where the backend publishes one, and the input rate for a model without one. The display
> stays an estimate; your Haven usage record is the actual charge.



## Use with other OpenAI-compatible tools (HTTP proxy)

Tools that only accept a `baseURL` (Cline, Aider, Continue, Zed, …) can't load a provider package,
so run the bundled localhost proxy — it uses the **same relay core** and exposes a plain
OpenAI-compatible endpoint.

**Install globally** (once):

```bash
npm install -g "github:jan3dev/haven-proxy#semver:*"
```

**Save your API key** (once — stored at `~/.haven-proxy/config.json`, mode 0600):

```bash
haven-proxy login
# prompts for the key with hidden input (recommended)
# or pass it directly for scripting/CI:
haven-proxy login --api-key hvn1_…
```

To point at a different backend, pass `--base-url` (https only). On its own it reuses the key you
already saved, so you can move between backends without retyping it:

```bash
haven-proxy login --base-url https://ankara.aquabtc.com
haven-proxy login --api-key hvn1_… --base-url https://ankara.aquabtc.com   # change both at once
```

The key is always verified against the backend you pass, and `login` refuses to save a key the
backend rejects. Add `--force` to save it anyway — useful when a key is provisioned but not yet
active.

**Run (foreground):**

```bash
haven-proxy
```

**Run in the background** (all platforms — spawns a detached process, logs to `~/.haven-proxy/proxy.log`):

```bash
haven-proxy start             # start in the background (accepts the same flags as serve)
haven-proxy status            # pid, endpoint, key balance
haven-proxy stop              # stop the background proxy
haven-proxy startup on        # also start it automatically at login (Windows; off to undo)
```

`start` refuses to double-start (it probes `/health` first) and prints the log path on failure.
Prefer `login` over passing `--api-key` to `start` — command-line flags are visible in process
listings. If you'd rather manage the process yourself, PM2 still works
(`pm2 start haven-proxy -- serve`), as do `nohup` / `Start-Process`.

**Other commands:**

```bash
haven-proxy validate          # check key validity and account balance
haven-proxy logout            # remove saved credentials
haven-proxy --version         # print the version (matches the release it came from)
haven-proxy --help            # show all options
```

Credentials are resolved in this order: `--api-key` flag → `HAVEN_API_KEY` env var → `~/.haven-proxy/config.json`. The `.env` / `npm start` flow still works unchanged for existing setups.

**Proxy flags** (all optional — override env vars and saved config):

```
-k, --api-key      hvn1_…   Haven API key              [env: HAVEN_API_KEY]
-u, --base-url     <url>    Ankara origin              [env: HAVEN_BASE_URL] (default: https://ankara.aquabtc.com)
-p, --port         <n>      Port to listen on          [env: PORT]           (default: 3301)
-H, --host         <host>   Host to bind to            [env: HOST]           (default: 127.0.0.1)
-m, --models       <list>   Comma-separated model ids  [env: HAVEN_MODELS]
-t, --timeout      <ms>     Per-request deadline       [env: HAVEN_TIMEOUT_MS] (default: 300000)
    --allow-remote          Allow non-loopback binding [env: HAVEN_ALLOW_REMOTE=1]
```

Smoke test:

```bash
curl http://127.0.0.1:3301/v1/models

curl -N http://127.0.0.1:3301/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"gpt-oss-120b","stream":true,"messages":[{"role":"user","content":"Say hi in one sentence."}]}'
# → SSE chunks, then: data: [DONE]
```

Point any OpenAI-compatible client at `http://127.0.0.1:3301/v1` with any dummy API key (the real
`hvn1_` secret stays in the proxy's `.env`).

## Configuration

Settings resolve in this order: CLI flags → environment variables → saved config
(`~/.haven-proxy/config.json`). When running from the repository, `npm start` also reads a `.env`
file (`cp .env.example .env`, then edit):

| Var                | Meaning                                                                                                                                                                                                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HAVEN_BASE_URL`   | Origin of the Ankara backend serving Haven. Defaults to `https://ankara.aquabtc.com`. Override for staging/local dev. **HTTPS required** — the relay never talks plaintext.                                                                       |
| `HAVEN_API_KEY`    | Your `hvn1_…` key. Lives **only** here, never in `opencode.json`.                                                                                                                                                                                                                |
| `HOST` / `PORT`    | Where the proxy listens. Defaults `127.0.0.1:3301`.                                                                                                                                                                                                                              |
| `HAVEN_MODELS`     | Comma-separated model ids exposed at `/v1/models`. Overrides the live list from `/pricing/` — set it only to try an id before the backend publishes it, since the proxy then also stops rejecting unknown ids. Ids use `-`, not `.` (e.g. `kimi-k3-1-pro`, not `kimi-k3.1-pro`). |
| `HAVEN_TIMEOUT_MS` | Per-request upstream deadline in ms (default `300000`). A hung enclave call is cut off with HTTP 504 instead of hanging forever. The in-process provider takes the same value as `options.timeoutMs`.                                                                            |

## Standalone executable (no Node required)

Every [GitHub Release](../../releases) ships single-file binaries built with Node's
[Single Executable Application](https://nodejs.org/api/single-executable-applications.html) support —
the full proxy CLI with the Node runtime baked in:

| Platform | File |
| --- | --- |
| Windows x64 | `haven-proxy-win-x64.exe` |
| macOS (Apple Silicon) | `haven-proxy-macos-arm64` |
| Linux x64 | `haven-proxy-linux-x64` |

```bash
# macOS / Linux: make it executable first
chmod +x haven-proxy-macos-arm64

./haven-proxy-macos-arm64 --version   # which release this binary is from
```

Filenames stay the same across releases (so `releases/latest/download/haven-proxy-win-x64.exe`
always works) — the release tag is baked into the binary and reported by `--version`.

All CLI commands work identically to the npm install and share the same
`~/.haven-proxy/config.json`, so the binary and a CLI install can coexist.

**Unsigned-binary warnings** (signing is a planned follow-up):

- **Windows SmartScreen** may warn on first run — "More info → Run anyway".
- **macOS Gatekeeper** quarantines browser downloads: right-click → Open once, or
  `xattr -d com.apple.quarantine haven-proxy-macos-arm64`.

To build locally instead: `npm ci && npm run build:exe` → `dist/haven-proxy(.exe)` for the
platform you're on (SEA doesn't cross-compile; CI builds each OS on its own runner).

Releases carry one version across the CLI, the binary and the installer: CI stamps it from the
pushed `v*` tag, and `npm run version:set 0.4.0` bumps every `package.json` at once for the
release commit.

## Why this exists

Haven's `chat/completions` endpoint is deliberately an **opaque EHBP relay**: the client
HPKE-encrypts the request body end-to-end to the inference enclave, and Haven only injects the real
upstream API key and meters tokens from usage the enclave reports out of band — it never sees your
prompt or the completion. OpenCode, on the other hand, speaks plaintext OpenAI: it POSTs JSON and
expects JSON/SSE back. It cannot encrypt a body to an enclave.

Rather than make Haven decrypt server-side (which would mean Haven reads every prompt — a trust
change), this proxy runs the `tinfoil` SDK **on your machine**. OpenCode talks plaintext to
`localhost`; the proxy attests the enclave, encrypts/decrypts locally, and relays ciphertext through
Haven. The encryption boundary stays on your machine. It is essentially a headless version of the
in-repo `templates/haven/verify_console.html`.

```
OpenCode ──plaintext OpenAI──▶  haven-proxy (localhost:3301)  ──EHBP/HPKE──▶  Haven  ──▶ enclave
                    ◀──── plaintext JSON / SSE ────  decrypt        ◀── ciphertext + usage header ──
```

## Trust note

This proxy keeps Haven's "we never see your prompts" guarantee intact. The alternative — a plaintext
OpenAI endpoint on Haven itself — would let the backend read all prompts/completions and is a
**team trust decision**, intentionally not implemented here.

## Requirements

- Node 24.22.1+ (the oldest Node 24 release that the `tinfoil` SDK supports) —
  **or no Node at all** with the [standalone executable](#standalone-executable-no-node-required).
- A Haven API key (`hvn1_…`) with a positive balance.
