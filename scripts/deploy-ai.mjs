import { readFileSync } from "node:fs";
import { signedRequestHeaders } from "../plugins/chassis/src/source-auth-sign.ts";
import { withSourceAuthNonce } from "../plugins/chassis/src/core-client.ts";
import { execSync } from "node:child_process";
const envSecret = readFileSync(".env", "utf8").match(/^CORE_SIGNING_SECRET=(.+)$/m)?.[1]?.trim();
const secret = envSecret ?? "test-secret-123";
const pid = execSync("docker exec weclaw psql -U postgres -d qm_dev -t -c 'SELECT id FROM projects LIMIT 1;'").toString().trim();
const scope = `group:web-project-${pid}`;
const server = readFileSync("/tmp/stats-app/server.js", "utf8");
const body = JSON.stringify({
  ownerScopeId: scope, createdBy: "kance-manager", createdInScope: scope, name: "stats-ai-dashboard4",
  entrypoint: "node server.js",
  files: [{ path: "server.js", data: server }],
  env: {
    CORE_API_URL: "http://172.22.0.1:8080",
    CORE_SIGNING_SECRET: secret,
    PROJECT_ID: pid,
    LLM_API_KEY: "llm_QUdRNYHIUhhIQZXDfXq1jRCiaQTp0GSF",
  },
});
const path = withSourceAuthNonce("/v1/deployments", secret);
const headers = signedRequestHeaders(secret, "POST", path, body, { "content-type": "application/json" });
const r = await fetch(`http://127.0.0.1:8080${path}`, { method: "POST", headers, body });
const text = await r.text();
console.log("status:", r.status, text.slice(0, 160));
