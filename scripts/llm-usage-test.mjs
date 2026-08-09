import { readFileSync } from "node:fs";
import { signedRequestHeaders } from "../plugins/chassis/src/source-auth-sign.ts";
import { withSourceAuthNonce } from "../plugins/chassis/src/core-client.ts";
const envSecret = readFileSync(".env", "utf8").match(/^CORE_SIGNING_SECRET=(.+)$/m)?.[1]?.trim();
const secret = envSecret ?? "test-secret-123";
const path = withSourceAuthNonce("/v1/llm/usage", secret);
const headers = signedRequestHeaders(secret, "GET", path, "", {});
const r = await fetch(`http://127.0.0.1:8080${path}`, { headers });
const d = await r.json();
console.log("status:", r.status);
for (const u of d.usage ?? []) {
  console.log(`${u.scopeLabel}: ${u.calls}次 in=${u.inputTokens} out=${u.outputTokens} total=${u.totalTokens} cost=$${u.costUsd.toFixed(6)}`);
}
