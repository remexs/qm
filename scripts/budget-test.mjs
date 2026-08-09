import { readFileSync } from "node:fs";
import { signedRequestHeaders } from "../plugins/chassis/src/source-auth-sign.ts";
import { withSourceAuthNonce } from "../plugins/chassis/src/core-client.ts";
const envSecret = readFileSync(".env", "utf8").match(/^CORE_SIGNING_SECRET=(.+)$/m)?.[1]?.trim();
const secret = envSecret ?? "test-secret-123";
const scope = "group:web-project:budget-test";
async function signed(method, path, body) {
  const p = withSourceAuthNonce(path, secret);
  const h = signedRequestHeaders(secret, method, p, body ? JSON.stringify(body) : "", { "content-type": "application/json" });
  const r = await fetch(`http://127.0.0.1:8080${p}`, { method, headers: h, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json() };
}
const keyRes = await signed("POST", "/v1/llm/keys", { scope, label: "budget-test" });
const key = keyRes.body.key;
await signed("PUT", "/v1/llm/budgets/" + encodeURIComponent(scope), { usdPerWindow: 0.0000001, windowMs: 86400000 });
const call = () => fetch("http://127.0.0.1:8080/v1/chat/completions", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
  body: JSON.stringify({ model: "deepseek-v4-flash", messages: [{ role: "user", content: "hi" }] }),
});
const r1 = await call();
console.log("调用 1（超预算应 429）:", r1.status);
const d1 = await r1.json();
console.log("  →", d1.error, d1.message?.slice(0, 50));
const r2 = await call();
console.log("调用 2（仍 429）:", r2.status);
await signed("PUT", "/v1/llm/budgets/" + encodeURIComponent(scope), { usdPerWindow: 10, windowMs: 86400000 });
const r3 = await call();
console.log("恢复预算后调用 3:", r3.status, (await r3.json()).choices?.[0]?.message?.content?.slice(0, 30));
