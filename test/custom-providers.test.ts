import { test } from "node:test";
import assert from "node:assert/strict";
import { setCustomProviders, parseProvidersEnv, apiKeyFor, renderModelsJson, type CustomProviderConfig } from "../src/model/custom-providers.ts";
import { resolveModel } from "../src/model/pi-models.ts";

const SAMPLE = [
  {
    id: "my-gateway",
    name: "自建网关",
    baseUrl: "https://gateway.example.com/v1",
    apiKeyEnv: "GATEWAY_KEY",
    models: ["deepseek-v4-flash", "deepseek-v4-pro"],
  },
] as CustomProviderConfig[];

test("parseProvidersEnv accepts array and record forms, rejects junk", () => {
  const fromArray = parseProvidersEnv(JSON.stringify(SAMPLE));
  assert.equal(fromArray.length, 1);
  const first = fromArray[0]!;
  assert.equal(first.id, "my-gateway");
  assert.equal(first.baseUrl, "https://gateway.example.com/v1");
  assert.deepEqual(first.models, ["deepseek-v4-flash", "deepseek-v4-pro"]);
  assert.equal(first.api, "openai-completions");

  const fromRecord = parseProvidersEnv(JSON.stringify({ gw: { baseUrl: "https://x/v1", models: ["gpt-5.6-sol"] } }));
  assert.equal(fromRecord[0]!.id, "gw");

  assert.deepEqual(parseProvidersEnv(undefined), []);
  assert.deepEqual(parseProvidersEnv("not json"), []);
  assert.deepEqual(parseProvidersEnv("[]"), []);
  assert.deepEqual(parseProvidersEnv('[{"id":"x"}]'), []);
  assert.deepEqual(parseProvidersEnv('[{"id":"x","baseUrl":"https://x","models":[]}]'), []);
});

test("resolveModel routes a declared model to its custom provider, inheriting capability metadata", () => {
  setCustomProviders(SAMPLE);
  const routed = resolveModel("deepseek-v4-flash");
  assert.ok(routed);
  assert.equal(routed.provider, "my-gateway");
  assert.equal(routed.baseUrl, "https://gateway.example.com/v1");
  assert.equal((routed.compat as { thinkingFormat?: string })?.thinkingFormat, "deepseek");

  const untouched = resolveModel("claude-opus-5");
  assert.ok(untouched);
  assert.equal(untouched.provider, "anthropic");

  setCustomProviders([]);
  const restored = resolveModel("deepseek-v4-flash");
  assert.ok(restored);
  assert.equal(restored.provider, "opencode-go");
});

test("apiKeyFor reads the declared env and renderModelsJson emits the pi models.json shape", () => {
  const key = "sk-test-123";
  process.env.GATEWAY_KEY = key;
  assert.equal(apiKeyFor(SAMPLE[0]!), key);
  delete process.env.GATEWAY_KEY;
  assert.equal(apiKeyFor(SAMPLE[0]!), undefined);

  const rendered = JSON.parse(renderModelsJson(SAMPLE));
  assert.deepEqual(rendered.providers["my-gateway"].models, [{ id: "deepseek-v4-flash" }, { id: "deepseek-v4-pro" }]);
  assert.equal(rendered.providers["my-gateway"].baseUrl, "https://gateway.example.com/v1");
});
