import { writeFileSync } from "node:fs";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const targets = await (await fetch("http://127.0.0.1:9222/json")).json();
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", rej); });
let msgId = 0;
const send = (method, params = {}) => new Promise((resolve) => {
  const id = ++msgId;
  const handler = (ev) => { const m = JSON.parse(String(ev.data)); if (m.id === id) { ws.removeEventListener("message", handler); resolve(m); } };
  ws.addEventListener("message", handler);
  ws.send(JSON.stringify({ id, method, params }));
});

const COLLECT = [
  "(function(){",
  "  const parts = [];",
  "  function walk(root){",
  "    if (!root) return;",
  "    if (root.nodeType === 3) { const t = root.textContent || ''; if (t.trim()) parts.push(t); return; }",
  "    if (root.nodeType === 1) {",
  "      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA)$/.test(root.tagName)) return;",
  "      if (root.shadowRoot) walk(root.shadowRoot);",
  "      for (const el of root.childNodes) walk(el);",
  "    }",
  "  }",
  "  walk(document.body || document.documentElement);",
  "  return parts.join('\\n');",
  "})()",
].join("\n");

const NAV = "document.querySelectorAll('nav a, nav button, .navrow, .sidebar a, [class*=nav] a, [class*=menu] [class*=item], header a').forEach(el=>{ if(el.offsetParent!==null) el.click() })";

async function scan(url, name) {
  await send("Page.navigate", { url });
  await sleep(3500);
  const samples = [];
  const grab = async (label) => {
    await sleep(1200);
    const { result } = await send("Runtime.evaluate", { expression: COLLECT, returnByValue: true });
    const text = result?.result?.value ?? "";
    const lines = [];
    for (const line of text.split("\n")) {
      const t = line.trim();
      if (!t || t.length < 3) continue;
      if (/^[\u4e00-\u9fff0-9\s，。！？、；：""''（）—…·%$&@#+=/\\\-_.,;:!?'"()\[\]{}<>^~|`]+$/.test(t)) continue;
      if (/[A-Za-z]{2}/.test(t)) lines.push(t);
    }
    samples.push({ label, english: [...new Set(lines)] });
  };
  await grab("initial");
  await send("Runtime.evaluate", { expression: NAV });
  await grab("click-navs");
  return { name, samples };
}
const results = [];
for (const [url, name] of [
  ["http://localhost:8096/", "web-ui"],
  ["http://localhost:8090/admin/", "admin"],
]) {
  try { results.push(await scan(url, name)); }
  catch (e) { results.push({ name, error: e.message }); }
}
writeFileSync("D:/code/qm/scripts/cdp-scan-result.json", JSON.stringify(results, null, 2), "utf8");
ws.close();
console.log("done");
