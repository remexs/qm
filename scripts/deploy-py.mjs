import { readFileSync } from "node:fs";
import { signedRequestHeaders } from "../plugins/chassis/src/source-auth-sign.ts";
import { withSourceAuthNonce } from "../plugins/chassis/src/core-client.ts";
import { execSync } from "node:child_process";
const envSecret = readFileSync(".env", "utf8").match(/^CORE_SIGNING_SECRET=(.+)$/m)?.[1]?.trim();
const secret = envSecret ?? process.env.CORE_SIGNING_SECRET ?? "test-secret-123";
const pid = execSync("docker exec weclaw psql -U postgres -d qm_dev -t -c 'SELECT id FROM projects LIMIT 1;'").toString().trim();
const scope = `group:web-project-${pid}`;
const html = `<html><head><meta charset="utf-8"><title>Python 应用演示</title></head><body style="font-family:sans-serif;padding:2rem"><h1>🐍 Python 部署验证</h1><p>部署镜像支持 python3 —— 此页面由 python3 -m http.server 提供</p><p>时间: ${new Date().toISOString()}</p></body></html>`;
const body = JSON.stringify({
  ownerScopeId: scope, createdBy: "kance-manager", name: "py-demo-app",
  entrypoint: "python3 -m http.server 8080",
  files: [{ path: "index.html", data: html }],
});
const path = withSourceAuthNonce("/v1/deployments", secret);
const headers = signedRequestHeaders(secret, "POST", path, body, { "content-type": "application/json" });
const r = await fetch(`http://127.0.0.1:8080${path}`, { method: "POST", headers, body });
const text = await r.text();
console.log("status:", r.status, text.slice(0, 150));
