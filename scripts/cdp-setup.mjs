const targets = await (await fetch("http://127.0.0.1:9222/json")).json();
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", rej); });
let msgId = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((resolve) => {
  const id = ++msgId;
  pending.set(id, resolve);
  ws.send(JSON.stringify({ id, method, params }));
});
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(String(ev.data));
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
const evalJS = async (expr) => {
  const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true });
  return r.result?.result?.value;
};
await send("Page.navigate", { url: "http://localhost:8098/admin/" });
await new Promise((r) => setTimeout(r, 6000));
await evalJS(`[...document.querySelectorAll('a,[role=tab],button')].find(el=>/模型与浏览/.test(el.textContent||''))?.click()`);
await new Promise((r) => setTimeout(r, 2500));
// 强制显示卡片 + 添加模型
const add1 = await evalJS(`(()=>{
  const card = document.getElementById('card-webui-models');
  if (card) card.classList.remove('hidden');
  const a = document.getElementById('webui-models-add');
  if (!a) return 'no-input';
  a.value='deepseek-v4-flash';
  a.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  return 'add-flash';
})()`);
console.log("1:", add1);
await new Promise((r) => setTimeout(r, 800));
const add2 = await evalJS(`(()=>{
  const a = document.getElementById('webui-models-add');
  if (!a) return 'no-input';
  a.value='deepseek-v4-pro';
  a.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  return 'add-pro';
})()`);
console.log("2:", add2);
await new Promise((r) => setTimeout(r, 800));
const chips = await evalJS(`[...document.querySelectorAll('#webui-models-chips [data-chip]')].map(c=>c.textContent.trim())`);
console.log("chips:", JSON.stringify(chips));
if (chips.length) {
  await evalJS(`document.querySelector('[data-save="webui-models"]')?.click(); 'save'`);
  await new Promise((r) => setTimeout(r, 2500));
  const st = await evalJS(`(document.getElementById('st-webui-models')||{}).textContent || ''`);
  console.log("保存状态:", st.trim().slice(0,80));
}
ws.close();
