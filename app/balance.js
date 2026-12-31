// The key's balance, cached. A native menu cannot change while it is open, so
// callers refresh on hover and on open, and the value shown is the last one known.
import { loadConfig, DEFAULT_BASE_URL } from "haven-proxy/config";
import { validateKey, formatBalance } from "haven-proxy/relay";
import { notifyChange } from "./change-bus.js";

const MAX_AGE_MS = 60_000;

let balance = { status: "pending", text: "" };
let checkedAt = 0;
let pending = false;

export const currentBalance = () => balance;

// Record a validateKey() result. The settings save already has one in hand, so
// it stores that instead of asking the backend twice.
export function recordBalance(result) {
  balance = result.ok ? { status: "ok", text: formatBalance(result) }
    : result.reason === "invalid_key" ? { status: "invalid_key", text: "" }
    : result.reason === "empty_balance" ? { status: "empty", text: "$0.00" }
    : { status: "unreachable", text: "" };
  checkedAt = Date.now();
  notifyChange();
}

export function refreshBalance({ force = false } = {}) {
  if (pending || (!force && Date.now() - checkedAt < MAX_AGE_MS)) return;
  const { cfg } = loadConfig();
  if (!cfg.apiKey) return;
  pending = true;
  const root = `${(cfg.baseURL || DEFAULT_BASE_URL).replace(/\/+$/, "")}/api/v1/haven`;
  validateKey(root, cfg.apiKey) // never rejects: a network failure is "unreachable"
    .then(recordBalance)
    .finally(() => {
      pending = false;
    });
}
