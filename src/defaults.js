// Shared defaults, kept in a leaf module that imports nothing so config.js and
// server.js can both use them without an import cycle. Both re-export the names
// they used to own, so no import site outside src/ has to change.

export const DEFAULT_BASE_URL = "https://ankara.aquabtc.com";
export const DEFAULT_PORT = 3301;

// Context/output ceiling for a model the backend serves but this list doesn't
// describe — a conservative floor, since guessing high truncates real requests.
export const DEFAULT_LIMIT = { context: 131072, output: 32768 };

// Bootstrap catalog: what we assume the backend serves until it tells us
// otherwise. The live list comes from the backend's pricing endpoint (see
// src/catalog.js); this is only the fallback for a first run with no network,
// and it fills any field the endpoint doesn't publish yet. An entry here is not
// proof a model still exists — models get retired upstream. Capability fields
// are optional and only stated where known; the backend's values outrank them.
// Costs are USD per 1M tokens, as the backend's pricing endpoint published them on 2026-12-02.
export const MODELS = [
  { id: "gpt-oss-120b", name: "GPT-OSS 120B (Haven)", limit: { context: 131072, output: 32768 }, cost: { input: 0.16, output: 0.63 }, capabilities: { tool_call: true, reasoning: true } },
  { id: "gpt-oss-safeguard-120b", name: "GPT-OSS Safeguard 120B (Haven)", limit: { context: 131072, output: 32768 }, cost: { input: 0.16, output: 0.63 }, capabilities: { tool_call: true, reasoning: true } },
  { id: "kimi-k3-1-pro", name: "Kimi K3.1 Pro (Haven)", limit: { context: 262144, output: 65536 }, cost: { input: 4.2, output: 21 }, capabilities: { tool_call: true, reasoning: true } },
  { id: "glm-5-3",      name: "GLM-5.3 (Haven)",      limit: { context: 1048576, output: 65536 }, cost: { input: 1.89, output: 6.04 }, capabilities: { tool_call: true, reasoning: true } },
  { id: "gemma4-31b",   name: "Gemma 4 31B (Haven)",  limit: { context: 262144, output: 32768 }, cost: { input: 0.42, output: 1.05 }, capabilities: { tool_call: true, reasoning: true } },
  { id: "llama3-3-70b", name: "Llama 3.3 70B (Haven)", limit: { context: 131072, output: 32768 }, cost: { input: 1.84, output: 2.89 }, capabilities: { tool_call: true } },
  { id: "deepseek-v4-1-flash", name: "DeepSeek V4.1 Flash (Haven)", limit: { context: 1048576, output: 65536 }, cost: { input: 0.63, output: 1.52 }, capabilities: { tool_call: true, reasoning: true } },
];

export const MODEL_IDS = MODELS.map((m) => m.id);

// Preferred default model for fresh OpenCode setups. If the live catalog no
// longer serves it, fall back to whatever the backend lists first.
export const DEFAULT_MODEL_ID = "glm-5-3";
// What earlier releases wrote as the default (see migrateOpencodeDefaultModel in config.js).
export const OLD_DEFAULT_MODEL_ID = "gpt-oss-120b";
export const defaultModelId = (models = MODELS) =>
  models.some((m) => m.id === DEFAULT_MODEL_ID) ? DEFAULT_MODEL_ID : models[0]?.id;

const BUILTIN_BY_ID = new Map(MODELS.map((m) => [m.id, m]));

// Turn the backend's catalog rows (see fetchCatalog in relay.js) into full
// catalog entries. The backend is the one component that knows what it serves,
// so every field it publishes wins; MODELS only fills the gaps, which is why a
// model we've never heard of still registers cleanly. Resolution is per field,
// not per entry — a backend that publishes context_length but not max_output
// still gets the built-in output ceiling.
export const mergeCatalog = (fetched) =>
  fetched.map((row) => {
    const builtin = BUILTIN_BY_ID.get(row.id);
    const capabilities = { ...builtin?.capabilities, ...row.capabilities };
    const modalities = row.modalities ?? builtin?.modalities;
    const status = row.status ?? builtin?.status;
    // Undefined fields are omitted, not written as null — it keeps the generated
    // opencode.json minimal and the staleness comparison in config.js stable.
    return {
      id: row.id,
      name: row.name ? `${row.name} (Haven)` : (builtin?.name ?? `${row.id} (Haven)`),
      limit: {
        context: row.limit?.context ?? builtin?.limit?.context ?? DEFAULT_LIMIT.context,
        output: row.limit?.output ?? builtin?.limit?.output ?? DEFAULT_LIMIT.output,
      },
      cost: row.cost,
      ...(Object.keys(capabilities).length && { capabilities }),
      ...(modalities && { modalities }),
      ...(status && { status }),
      ...(row.sunset_on && { sunset_on: row.sunset_on }),
    };
  });

// Shape OpenCode expects under provider.<id>.models. Its schema takes the
// capability booleans flat on the model entry; sunset_on is proxy-only (it
// drives the retirement warning) and deliberately never written.
export const opencodeModels = (models = MODELS) =>
  Object.fromEntries(
    models.map(({ id, name, limit, cost, capabilities, modalities, status }) => [
      id,
      {
        name,
        limit,
        // The enclave reports cached prompt tokens for every model, and OpenCode
        // prices them at cache_read or at 0. A model with no cached rate bills
        // them as plain input, so say so.
        cost: { ...cost, cache_read: cost.cache_read ?? cost.input },
        ...capabilities,
        ...(modalities && { modalities }),
        ...(status && { status }),
      },
    ]),
  );
