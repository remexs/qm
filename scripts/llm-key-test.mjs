import { readFileSync } from "node:fs";
import { signedRequestHeaders } from "../plugins/chassis/src/source-auth-sign.ts";
import { withSourceAuthNonce } from "../plugins/chassis/src/core-client.ts";
const envSecret = readFileSync(".env", "utf8").match(/^CORE_SIGNING_SECRET=(.+)$/m)?.[1]?.trim();
const secret = envSecret ?? "test-secret-123";
async function signed(method, path, body) {
  const p = withSourceAuthNonce(path, secret);
  const h = signedRequestHeaders(secret, method, p, body ? JSON.stringify(body) : "", { "content-type": "application/json" });
  const r = await fetch(`http://127.0.0.1:8080${p}`, { method, headers: h, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json() };
}
const scope = "group:web-project:stats-app";
const keyRes = await signed("POST", "/v1/llm/keys", { scope, label: "统计面板 AI 助手" });
console.log("签发 key:", keyRes.status, keyRes.body.key ? "key=" + keyRes.body.key.slice(0, 12) + "..." : JSON.stringify(keyRes.body));
if (keyRes.body.key) {
  const r = await fetch("http://127.0.0.1:8080/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${keyRes.body.key}` },
    body: JSON.stringify({ model: "deepseek-v4-flash", messages: [{ role: "user", content: "你好" }] }),
  });
  const d = await r.json();
  console.log("Bearer 网关:", r.status, (d.choices?.[0]?.message?.content ?? JSON.stringify(d)).slice(0, 60));
}
const budgets = await signed("PUT", "/v1/llm/budgets/" + encodeURIComponent(scope), { usdPerWindow: 0.5, windowMs: 86400000 });
console.log("设预算:", budgets.status, JSON.stringify(budgets.body));
