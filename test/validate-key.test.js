// Tests for the account probe (validateKey) and its display text — fetch is mocked.
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { validateKey, formatBalance } from "../src/relay.js";

const realFetch = globalThis.fetch;
const account = (body, status = 200) => {
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status });
};
const probe = () => validateKey("https://haven.test/api/v1/haven", "hvn1_test");

describe("validateKey", () => {
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("a balance in USD is returned as a number", async () => {
    account({ usd_balance: "12.5" });
    const result = await probe();
    assert.deepEqual(result, { ok: true, balance: 12.5 });
    assert.equal(formatBalance(result), "$12.50");
  });

  test("a zero balance is empty_balance", async () => {
    account({ usd_balance: "0.00" });
    assert.equal((await probe()).reason, "empty_balance");
  });

  test("a child key with no monthly cap is valid and shows no limit", async () => {
    account({ jan3_linked: true, child_key: { id: "k", monthly_cap: null, spend_this_month: "4.62" } });
    const result = await probe();
    assert.deepEqual(result, { ok: true, balance: null, uncapped: true });
    assert.equal(formatBalance(result), "no limit");
  });

  test("a response with no balance and a capped key never prints NaN", async () => {
    account({ child_key: { id: "k", monthly_cap: "20.00" } });
    const result = await probe();
    assert.deepEqual(result, { ok: true, balance: null, uncapped: false });
    assert.equal(formatBalance(result), "unknown");
  });

  test("401 is invalid_key", async () => {
    account({ detail: "nope" }, 401);
    assert.deepEqual(await probe(), { ok: false, reason: "invalid_key" });
  });
});
