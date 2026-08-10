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
const apps = await signed("GET", "/v1/external-apps");
const app = (apps.body.apps || [])[0];
console.log("应用:", app?.name, app?.id?.slice(0,8));
if (app) {
  const keyRes = await signed("POST", `/v1/external-apps/${app.id}/key`, { scope: "group:web-project-03bc6eca-83b6-4f0d-8e0d-647495b449bf", actorId: "kance-manager" });
  console.log("签发 key:", keyRes.status, keyRes.body.key ? keyRes.body.key.slice(0,14) + "..." : JSON.stringify(keyRes.body));
  if (keyRes.body.key) {
    const pid = "03bc6eca-83b6-4f0d-8e0d-647495b449bf";
    const r = await fetch(`http://127.0.0.1:8080/v1/tasks?principalId=kance-manager&projectId=${pid}`, {
      headers: { authorization: `Bearer ${keyRes.body.key}` },
    });
    console.log("Bearer key 调 tasks:", r.status, (await r.text()).slice(0, 120));
  }
  const keys = await signed("GET", "/v1/external-apps/keys");
  console.log("keys 列表:", (keys.body.keys || []).map(k => k.id + ":" + (k.revoked ? "revoked" : "active")).join(", "));
}
