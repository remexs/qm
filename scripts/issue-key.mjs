import { readFileSync } from "node:fs";
import { signedRequestHeaders } from "../plugins/chassis/src/source-auth-sign.ts";
import { withSourceAuthNonce } from "../plugins/chassis/src/core-client.ts";
import { execSync } from "node:child_process";
const envSecret = readFileSync(".env", "utf8").match(/^CORE_SIGNING_SECRET=(.+)$/m)?.[1]?.trim();
const secret = envSecret ?? "test-secret-123";
const pid = execSync("docker exec weclaw psql -U postgres -d qm_dev -t -c 'SELECT id FROM projects LIMIT 1;'").toString().trim();
const scope = `group:web-project-${pid}`;
const body = JSON.stringify({ scope, label: "stats-ai-dashboard" });
const path = withSourceAuthNonce("/v1/llm/keys", secret);
const headers = signedRequestHeaders(secret, "POST", path, body, { "content-type": "application/json" });
const r = await fetch(`http://127.0.0.1:8080${path}`, { method: "POST", headers, body });
const d = await r.json();
if (d.key) { console.log(d.key); } else { console.error(JSON.stringify(d)); process.exit(1); }
