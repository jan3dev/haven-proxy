// Tests for the relay core (src/relay.js) — run with `npm test` (node --test).
//
// The integration tests stand up a local HTTP server that plays Ankara and stub
// the attested client with one that POSTs in the clear and, like the SDK, hands
// back a non-2xx response as it is. That exercises the real classify/retry
// paths without enclaves or attestation.
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  classifyHavenError,
  sseLinesFor,
  createSecureRelay,
  fetchCatalog,
  INSUFFICIENT_BALANCE_MSG,
} from "../src/relay.js";

const envelope = (status, extraDetails = {}) => ({
  error_code: "HAVEN_UPSTREAM_ERROR",
  message: "External API error",
  details: { status, ...extraDetails },
});

describe("classifyHavenError", () => {
  test("wrapped upstream 429 → 429 upstream_rate_limited (old and new Haven status)", () => {
    for (const havenStatus of [502, 429]) {
      const err = classifyHavenError(havenStatus, envelope(429));
      assert.equal(err.status, 429);
      assert.equal(err.code, "upstream_rate_limited");
      assert.equal(err.type, "rate_limit_error");
    }
  });

  test("wrapped upstream 422 → enclave_key_mismatch", () => {
    const err = classifyHavenError(502, envelope(422));
    assert.equal(err.status, 502);
    assert.equal(err.code, "enclave_key_mismatch");
  });

  test("verbatim EHBP problem+json → enclave_key_mismatch with problem title", () => {
    const err = classifyHavenError(422, {
      type: "urn:ietf:params:ehbp:error:key-config",
      title: "key configuration mismatch",
    });
    assert.equal(err.status, 502);
    assert.equal(err.code, "enclave_key_mismatch");
    assert.match(err.message, /key configuration mismatch/);
  });

  test("wrapped 400/404 with upstream_message → forwarded status and message", () => {
    for (const status of [400, 404]) {
      const err = classifyHavenError(502, envelope(status, { upstream_message: "model not found" }));
      assert.equal(err.status, status);
      assert.equal(err.code, "upstream_rejected");
      assert.equal(err.message, "model not found");
      assert.equal(err.type, "invalid_request_error");
    }
  });

  test("wrapped 404 without upstream_message → generic 502", () => {
    const err = classifyHavenError(502, envelope(404));
    assert.equal(err.status, 502);
    assert.equal(err.code, "HAVEN_UPSTREAM_ERROR");
  });

  test("wrapped upstream 5xx surfaces the enclave's message alongside its status", () => {
    // The deprecated-model case: the enclave explains itself in a 503 body, and that
    // reason is the whole difference between "retry later" and "stop using this model".
    const err = classifyHavenError(
      502,
      envelope(503, { upstream_message: "model kimi-k2-6 has been deprecated" }),
    );
    assert.equal(err.status, 502); // 5xx stays retryable — only the message improves
    assert.equal(err.code, "HAVEN_UPSTREAM_ERROR");
    assert.match(err.message, /kimi-k2-6 has been deprecated/);
    assert.match(err.message, /HTTP 503/);
  });

  test("wrapped 5xx without upstream_message keeps the old generic text (older backend)", () => {
    const err = classifyHavenError(502, envelope(503));
    assert.equal(err.status, 502);
    assert.equal(err.message, "External API error");
  });

  test("wrapped 429 keeps its retry advice and adds the enclave's message when present", () => {
    const bare = classifyHavenError(502, envelope(429));
    assert.match(bare.message, /Wait a moment and retry/);
    const detailed = classifyHavenError(502, envelope(429, { upstream_message: "quota exhausted" }));
    assert.equal(detailed.status, 429);
    assert.match(detailed.message, /quota exhausted/);
    assert.match(detailed.message, /Wait a moment and retry/);
  });

  test("Haven's own statuses keep their meanings", () => {
    assert.equal(
      classifyHavenError(400, { error_code: "HAVEN_BALANCE_INSUFFICIENT" }).code,
      "insufficient_balance",
    );
    assert.equal(classifyHavenError(402, {}).code, "insufficient_balance");
    assert.equal(
      classifyHavenError(400, { error_code: "HAVEN_BALANCE_INSUFFICIENT" }).message,
      INSUFFICIENT_BALANCE_MSG,
    );
    assert.equal(classifyHavenError(401, {}).code, "invalid_api_key");
    assert.equal(classifyHavenError(409, {}).code, "request_in_progress");
    assert.equal(classifyHavenError(418, {}).status, 502);
    assert.equal(classifyHavenError(503, {}).status, 503);
  });

  test("400 without HAVEN_BALANCE_INSUFFICIENT → passed through as invalid_request_error", () => {
    // e.g. Ankara's VALIDATION_ERROR for an oversized payload — a real 400 that
    // isn't a balance problem and must not be reported as one.
    const err = classifyHavenError(400, {
      error_code: "VALIDATION_ERROR",
      message: "Payload exceeds 262144 bytes.",
    });
    assert.equal(err.status, 400);
    assert.equal(err.type, "invalid_request_error");
    assert.equal(err.code, "VALIDATION_ERROR");
    assert.equal(err.message, "Payload exceeds 262144 bytes.");
  });
});

describe("sseLinesFor", () => {
  test("re-emits a buffered completion losslessly and terminates with [DONE]", () => {
    const lines = sseLinesFor(
      {
        id: "c1",
        created: 1,
        model: "m",
        choices: [{ index: 0, message: { role: "assistant", content: "hello world" }, finish_reason: "stop" }],
      },
      false,
    );
    const deltas = lines
      .filter((l) => l.startsWith("data: {"))
      .map((l) => JSON.parse(l.slice(6)));
    const text = deltas.map((d) => d.choices[0]?.delta?.content ?? "").join("");
    assert.equal(text, "hello world");
    assert.equal(deltas.at(-1).choices[0].finish_reason, "stop");
    assert.equal(lines.at(-1), "data: [DONE]\n\n");
  });
});

describe("fetchCatalog", () => {
  const ROOT = "https://ankara.example.com/api/v1/haven";
  const realFetch = globalThis.fetch;
  const withFetch = async (impl, run) => {
    globalThis.fetch = impl;
    try {
      return await run();
    } finally {
      globalThis.fetch = realFetch;
    }
  };
  const jsonResponse = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  test("parses string decimals into numbers, keeping id and name", async () => {
    let url;
    const result = await withFetch(
      async (input) => {
        url = String(input);
        return jsonResponse([
          { id: "kimi-k3", name: "Kimi K3", input_cost: "1.250000", output_cost: "5.250000" },
          { id: "gpt-oss-120b", name: "GPT-OSS 120B", input_cost: "0.900000", output_cost: "3.600000" },
        ]);
      },
      () => fetchCatalog(ROOT),
    );
    assert.equal(url, `${ROOT}/pricing/`);
    assert.deepEqual(result, {
      ok: true,
      models: [
        { id: "kimi-k3", name: "Kimi K3", cost: { input: 1.25, output: 5.25 } },
        { id: "gpt-oss-120b", name: "GPT-OSS 120B", cost: { input: 0.9, output: 3.6 } },
      ],
    });
  });

  test("maps a published cached prompt rate to cost.cache_read", async () => {
    const result = await withFetch(
      async () =>
        jsonResponse([
          { id: "cached", input_cost: "4.20", cached_input_cost: "0.42", output_cost: "21" },
          { id: "free-cache", input_cost: "1", cached_input_cost: "0.00", output_cost: "2" },
          { id: "no-cache", input_cost: "1", cached_input_cost: null, output_cost: "2" },
          { id: "bad-cache", input_cost: "1", cached_input_cost: "-1", output_cost: "2" }, // model stays
        ]),
      () => fetchCatalog(ROOT),
    );
    assert.deepEqual(result.models.map((m) => m.cost), [
      { input: 4.2, output: 21, cache_read: 0.42 },
      { input: 1, output: 2, cache_read: 0 },
      { input: 1, output: 2 },
      { input: 1, output: 2 },
    ]);
  });

  test("network error and non-2xx → unreachable", async () => {
    const down = await withFetch(
      async () => { throw new TypeError("fetch failed"); },
      () => fetchCatalog(ROOT),
    );
    assert.deepEqual(down, { ok: false, reason: "unreachable" });

    const err500 = await withFetch(
      async () => jsonResponse({ detail: "boom" }, 500),
      () => fetchCatalog(ROOT),
    );
    assert.deepEqual(err500, { ok: false, reason: "unreachable" });
  });

  test("skips malformed entries, keeps valid ones", async () => {
    const result = await withFetch(
      async () =>
        jsonResponse([
          { id: "glm-5-2", input_cost: "2.00", output_cost: 7 }, // number is fine too
          { id: "", input_cost: "1", output_cost: "1" },          // empty id
          { id: "no-prices" },                                    // missing costs
          { id: "blank", input_cost: "", output_cost: "1" },      // blank string is not 0
          { id: "negative", input_cost: "-1", output_cost: "1" },
          "not even an object",
        ]),
      () => fetchCatalog(ROOT),
    );
    assert.deepEqual(result, {
      ok: true,
      models: [{ id: "glm-5-2", name: "", cost: { input: 2, output: 7 } }],
    });
  });

  test("keeps the optional metadata the backend publishes", async () => {
    const result = await withFetch(
      async () =>
        jsonResponse([
          {
            id: "kimi-k3",
            name: "Kimi K3",
            input_cost: "1.58",
            output_cost: "5.51",
            context_length: 200000,
            max_output: "65536", // strings follow the cost convention
            capabilities: { tool_call: true, attachment: false, reasoning: true },
            modalities: { input: ["text", "image"], output: ["text"] },
            status: "active",
            sunset_on: "2026-12-01",
          },
        ]),
      () => fetchCatalog(ROOT),
    );
    assert.deepEqual(result.models, [
      {
        id: "kimi-k3",
        name: "Kimi K3",
        cost: { input: 1.58, output: 5.51 },
        limit: { context: 200000, output: 65536 },
        capabilities: { tool_call: true, attachment: false, reasoning: true },
        modalities: { input: ["text", "image"], output: ["text"] },
        status: "active",
        sunset_on: "2026-12-01",
      },
    ]);
  });

  // Backward-compatibility guarantee: today's backend shape must parse to
  // exactly today's row — no new keys, not even empty ones.
  test("a row without the new fields parses byte-identical to before", async () => {
    const result = await withFetch(
      async () => jsonResponse([{ id: "kimi-k3", name: "Kimi K3", input_cost: "1.58", output_cost: "5.51" }]),
      () => fetchCatalog(ROOT),
    );
    assert.deepEqual(result.models, [
      { id: "kimi-k3", name: "Kimi K3", cost: { input: 1.58, output: 5.51 } },
    ]);
  });

  test("drops just a malformed metadata field, never the servable row", async () => {
    const result = await withFetch(
      async () =>
        jsonResponse([
          {
            id: "kimi-k3",
            input_cost: "1.58",
            output_cost: "5.51",
            context_length: "big",                      // not a number
            max_output: -5,                             // not positive
            capabilities: { tool_call: "yes", reasoning: true, vision: true }, // non-boolean + unknown key
            modalities: { input: ["text", "smell"], output: [] },              // unknown enum + empty
            status: "retired",                          // not in the enum
            sunset_on: "someday",                       // not a date
          },
        ]),
      () => fetchCatalog(ROOT),
    );
    assert.deepEqual(result.models, [
      {
        id: "kimi-k3",
        name: "",
        cost: { input: 1.58, output: 5.51 },
        capabilities: { reasoning: true },
        modalities: { input: ["text"] },
      },
    ]);
  });

  test("a partial limit keeps the one valid side", async () => {
    const result = await withFetch(
      async () =>
        jsonResponse([
          { id: "kimi-k3", input_cost: "1", output_cost: "1", context_length: 200000, max_output: null },
        ]),
      () => fetchCatalog(ROOT),
    );
    assert.deepEqual(result.models[0].limit, { context: 200000 });
  });

  test("non-array body or nothing usable → bad_response", async () => {
    const notArray = await withFetch(
      async () => jsonResponse({ prices: [] }),
      () => fetchCatalog(ROOT),
    );
    assert.deepEqual(notArray, { ok: false, reason: "bad_response" });

    const allInvalid = await withFetch(
      async () => jsonResponse([{ id: "x", input_cost: "NaN", output_cost: "1" }]),
      () => fetchCatalog(ROOT),
    );
    assert.deepEqual(allInvalid, { ok: false, reason: "bad_response" });
  });
});

describe("relay integration (fake Ankara + stubbed client)", () => {
  const COMPLETION = {
    id: "cmpl-1",
    object: "chat.completion",
    created: 1,
    model: "gpt-oss-120b",
    choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
  };

  const SSE_FIRST = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n';
  const SSE_REST = 'data: {"choices":[],"usage":{"total_tokens":2}}\n\ndata: [DONE]\n\n';

  let server;
  let relayObj;
  let makeRelay; // build another stubbed relay (e.g. with a short deadline)
  let mode; // per-test server behaviour
  let hits;
  let resets;
  let gate; // resolved to release the tail of an "sse" response
  let openGate;

  // Turn a hang into a readable failure instead of stalling the whole run.
  const withTimeout = (promise, what, ms = 5000) =>
    Promise.race([
      promise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms).unref(),
      ),
    ]);

  before(async () => {
    server = createServer((req, res) => {
      hits++;
      switch (mode === "recover" && hits > 1 ? "ok" : mode) {
        case "sse": {
          res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
          res.write(SSE_FIRST);
          // The tail is withheld until the test has read the first frame: a
          // buffering relay would never hand that frame over, so this deadlocks
          // (and trips withTimeout) if the passthrough regresses.
          gate.then(() => {
            res.write(SSE_REST);
            res.end();
          });
          break;
        }
        case "ssehang": // headers + one frame, then never finishes
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(SSE_FIRST);
          break;
        case "recover": // first hit: pre-passthrough Haven wrapping the EHBP 422
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify(envelope(422)));
          break;
        case "always422":
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify(envelope(422)));
          break;
        case "problem422": // post-passthrough Haven relaying the EHBP signal verbatim
          res.writeHead(422, { "Content-Type": "application/problem+json" });
          res.end(JSON.stringify({ type: "urn:ietf:params:ehbp:error:key-config", title: "stale key" }));
          break;
        case "rate429":
          res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "30" });
          res.end(JSON.stringify(envelope(429)));
          break;
        case "balance400":
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error_code: "HAVEN_BALANCE_INSUFFICIENT", message: "empty" }));
          break;
        default:
          res.writeHead(200, {
            "Content-Type": "application/json",
            "X-Tinfoil-Usage-Metrics": "prompt=1,completion=1,total=2",
          });
          res.end(JSON.stringify(COMPLETION));
      }
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    const root = `http://127.0.0.1:${port}/api/v1/haven`;
    const stubClient = async (havenApiRoot) => ({
      baseURL: `${havenApiRoot}/`,
      // Looked up per call, so a test can swap globalThis.fetch to observe the hop.
      fetch: (url, init) => globalThis.fetch(url, init),
      reverify: async () => {
        resets++;
      },
    });
    makeRelay = (opts = {}) =>
      createSecureRelay({ havenApiRoot: root, apiKey: "hvn1_test", createClient: stubClient, ...opts });
    relayObj = makeRelay();
  });

  after(() => server.close());

  beforeEach(() => {
    hits = 0;
    resets = 0;
    gate = new Promise((resolve) => {
      openGate = resolve;
    });
  });

  test("a model the backend no longer serves is rejected without a relay attempt", async () => {
    const r = makeRelay();
    r.setServableModels(["gpt-oss-120b", "glm-5-2"]);

    const out = await r.relay({ model: "kimi-k2-6", messages: [] });

    assert.equal(out.ok, false);
    assert.equal(out.error.status, 404);
    assert.equal(out.error.code, "model_not_found");
    assert.match(out.error.message, /kimi-k2-6/);
    assert.match(out.error.message, /glm-5-2, gpt-oss-120b/); // sorted, so it reads as a menu
    assert.equal(hits, 0, "a deterministic failure must not cost a round trip");
  });

  test("a servable model — and an unknown catalog — still go upstream", async () => {
    const known = makeRelay();
    known.setServableModels(["gpt-oss-120b"]);
    assert.equal((await known.relay({ model: "gpt-oss-120b", messages: [] })).ok, true);

    // Never told what's servable: guessing would block models that do work.
    const blind = makeRelay();
    assert.equal((await blind.relay({ model: "who-knows", messages: [] })).ok, true);
    assert.equal(hits, 2);
  });

  test("a client that cannot be created → 502, and the next call tries again", async () => {
    let attempts = 0;
    const flaky = makeRelay({
      createClient: async (havenApiRoot) => {
        if (++attempts === 1) throw new Error("attestation relay unreachable");
        return { baseURL: `${havenApiRoot}/`, fetch: (url, init) => globalThis.fetch(url, init) };
      },
    });

    const failed = await flaky.relay({ model: "gpt-oss-120b", messages: [] });
    assert.equal(failed.ok, false);
    assert.equal(failed.error.status, 502);
    assert.doesNotMatch(failed.error.message, /unreachable/, "SDK error text must not leak");
    assert.equal(hits, 0);

    mode = "ok";
    assert.equal((await flaky.relay({ model: "gpt-oss-120b", messages: [] })).ok, true);
    assert.equal(attempts, 2);
  });

  test("the caller's abort reaches the upstream request", async () => {
    mode = "ssehang";
    const ctrl = new AbortController();
    const out = await relayObj.relay({ model: "gpt-oss-120b", messages: [], stream: true }, { signal: ctrl.signal });
    const reader = out.stream.getReader();
    await reader.read();
    ctrl.abort();
    await assert.rejects(withTimeout(reader.read(), "abort to reach the stream"), { name: "AbortError" });
  });

  test("wrapped stale-key 422 → re-attest, retry once, succeed", async () => {
    mode = "recover";
    const out = await relayObj.relay({ model: "gpt-oss-120b", messages: [] });
    assert.equal(out.ok, true);
    assert.equal(resets, 1);
    assert.equal(hits, 2);
  });

  test("persistent wrapped 422 → exactly one retry, enclave_key_mismatch", async () => {
    mode = "always422";
    const out = await relayObj.relay({ model: "gpt-oss-120b", messages: [] });
    assert.equal(out.ok, false);
    assert.equal(resets, 1);
    assert.equal(hits, 2);
    assert.equal(out.error.code, "enclave_key_mismatch");
  });

  test("verbatim EHBP 422 → no relay-level retry (the SDK owns that recovery)", async () => {
    mode = "problem422";
    const out = await relayObj.relay({ model: "gpt-oss-120b", messages: [] });
    assert.equal(out.ok, false);
    assert.equal(resets, 0);
    assert.equal(hits, 1);
    assert.equal(out.error.code, "enclave_key_mismatch");
    assert.match(out.error.message, /stale key/);
  });

  test("429 with Retry-After → descriptor carries retryAfter", async () => {
    mode = "rate429";
    const out = await relayObj.relay({ model: "gpt-oss-120b", messages: [] });
    assert.equal(out.ok, false);
    assert.equal(out.error.status, 429);
    assert.equal(out.error.code, "upstream_rate_limited");
    assert.equal(out.error.retryAfter, "30");
    assert.equal(hits, 1);
  });

  test("unrelated error → untouched path, no reset", async () => {
    mode = "balance400";
    const out = await relayObj.relay({ model: "gpt-oss-120b", messages: [] });
    assert.equal(out.ok, false);
    assert.equal(resets, 0);
    assert.equal(hits, 1);
    assert.equal(out.error.code, "insufficient_balance");
  });

  test("non-streamed success → completion and usage header round-trip", async () => {
    mode = "ok";
    const out = await relayObj.relay({ model: "gpt-oss-120b", messages: [] });
    assert.equal(out.ok, true);
    assert.equal(out.completion.choices[0].message.content, "hi");
    assert.equal(out.usage, "prompt=1,completion=1,total=2");
    assert.equal(out.wantStream, false);
  });

  test("streamed request relays stream:true upstream untouched", async () => {
    mode = "sse";
    let seen;
    const original = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      seen = JSON.parse(init.body);
      return original(input, init);
    };
    try {
      const out = await relayObj.relay({
        model: "gpt-oss-120b",
        messages: [],
        stream: true,
        stream_options: { include_usage: true },
      });
      openGate();
      await out.stream?.cancel();
    } finally {
      globalThis.fetch = original;
    }
    assert.equal(seen.stream, true, "stream:true must reach the enclave");
    assert.deepEqual(seen.stream_options, { include_usage: true });
  });

  test("SSE reply is handed back as a live stream, not buffered", async () => {
    mode = "sse";
    const out = await relayObj.relay({ model: "gpt-oss-120b", messages: [], stream: true });
    assert.equal(out.ok, true);
    assert.equal(out.wantStream, true);
    assert.ok(out.stream, "expected a passthrough stream");
    assert.equal(out.completion, undefined, "streamed replies must not be buffered");

    const reader = out.stream.getReader();
    const decode = (v) => new TextDecoder().decode(v);

    // Arrives while the server is still holding the rest of the response.
    const first = await withTimeout(reader.read(), "first SSE frame");
    assert.equal(decode(first.value), SSE_FIRST);

    openGate();
    let rest = "";
    for (;;) {
      const { done, value } = await withTimeout(reader.read(), "remaining SSE frames");
      if (done) break;
      rest += decode(value);
    }
    assert.equal(rest, SSE_REST);
  });

  test("non-SSE answer to a streamed request falls back to the buffered path", async () => {
    // A Haven deployment that ignores stream:true replies with plain JSON; the
    // caller still asked for a stream, so callers re-synthesize one downstream.
    mode = "ok";
    const out = await relayObj.relay({
      model: "gpt-oss-120b",
      messages: [],
      stream: true,
      stream_options: { include_usage: true },
    });
    assert.equal(out.ok, true);
    assert.equal(out.stream, undefined);
    assert.equal(out.wantStream, true);
    assert.equal(out.includeUsage, true);
    assert.equal(out.completion.choices[0].message.content, "hi");
  });

  test("deadline stays armed across the stream, not just its headers", async () => {
    mode = "ssehang";
    const short = makeRelay({ timeoutMs: 300 });
    const out = await short.relay({ model: "gpt-oss-120b", messages: [], stream: true });
    assert.equal(out.ok, true, "headers arrive fine; the hang is mid-stream");

    const reader = out.stream.getReader();
    assert.equal(new TextDecoder().decode((await reader.read()).value), SSE_FIRST);
    // The upstream never finishes — the request deadline must tear it down.
    await assert.rejects(withTimeout(reader.read(), "stream deadline"), (err) => {
      assert.doesNotMatch(err.message, /timed out waiting for/, "deadline never fired");
      return true;
    });
  });
});
