const $ = (id) => document.getElementById(id);
let CFG = { apiBase: "http://127.0.0.1:8080", secret: "" };
let workflows = [];
let tasks = [];
let projects = [];

(() => {
  const saved = localStorage.getItem("ext-workflow-cfg");
  if (saved) { try { CFG = { ...CFG, ...JSON.parse(saved) }; } catch { /* ignore */ } }
  $("apiBase").value = CFG.apiBase;
  if (CFG.secret) $("apiSecret").value = CFG.secret;
})();

async function hmacSha256(secret, data) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function signed(method, pathWithQuery, body) {
  const u = new URL(pathWithQuery, CFG.apiBase);
  u.searchParams.set("_sourceAuthNonce", `${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const p = u.pathname + u.search;
  const ts = Math.floor(Date.now() / 1000);
  const canonical = `${method}\n${p}\n${body ? JSON.stringify(body) : ""}`;
  const signature = await hmacSha256(CFG.secret, `v0:${ts}:${canonical}`);
  const r = await fetch(`${CFG.apiBase}${p}`, {
    method,
    headers: { "content-type": "application/json", "x-timestamp": String(ts), "x-signature": `v0=${signature}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

function notice(msg, ok) {
  const el = $("notice");
  el.className = "notice " + (ok ? "ok" : "err");
  el.textContent = msg;
}

function stepBadges(task) {
  const steps = task.steps || [];
  return `<div class="steps">${steps.map((s) => {
    const done = task.stepConclusions && task.stepConclusions[s.id];
    const cur = task.currentStep === s.id;
    return `<span class="step ${done ? "done" : ""} ${cur ? "cur" : ""}">${s.name || s.id}${s.parallel ? " ⑂" : ""}</span>`;
  }).join("")}</div>`;
}

function progressBar(task) {
  const steps = task.steps || [];
  const doneCount = steps.filter((s) => task.stepConclusions && task.stepConclusions[s.id]).length;
  const cur = task.currentStep ? steps.findIndex((s) => s.id === task.currentStep) : -1;
  return `<div class="progress">${steps.map((s, i) => `<i class="${i < doneCount ? "done" : i === cur ? "cur" : ""}"></i>`).join("")}</div>`;
}

function statusBadge(status) {
  const map = { approved: ["ok", "已通过"], in_review: ["run", "审批中"], returned: ["warn", "已退回"], branching: ["run", "分支中"], rejected: ["warn", "已拒绝"], archived: ["warn", "已归档"] };
  const [cls, label] = map[status] || ["run", status];
  return `<span class="badge ${cls}">${label}</span>`;
}

function renderTasks() {
  const tb = $("taskRows");
  tb.innerHTML = tasks.map((t) => `<tr>
    <td>${t.title}</td>
    <td>${workflows.find((w) => w.id === t.workflowId)?.name || t.workflowId || "—"}</td>
    <td>${t.currentStep ? (t.steps?.find((s) => s.id === t.currentStep)?.name || t.currentStep) : "—"}</td>
    <td>${t.currentAssignee || "—"}</td>
    <td>${statusBadge(t.status)}</td>
    <td>${progressBar(t)}${stepBadges(t)}</td>
    <td>
      ${(t.status === "in_review" || t.status === "branching" || t.status === "returned") ? `<button onclick="openAdvance('${t.id}')">${t.status === "returned" ? "重新推进" : "推进"}</button> <button class="ghost" onclick="openReturn('${t.id}')">退回</button>` : ""}
      ${t.status === "in_review" && t.currentStep === "final_review" ? `<button class="ok" onclick="decide('${t.id}',true)">通过</button> <button class="warn" onclick="decide('${t.id}',false)">拒绝</button>` : ""}
    </td>
  </tr>`).join("") || `<tr><td colspan="7" class="muted">暂无任务——先创建</td></tr>`;
}

async function loadAll() {
  await loadWorkflows();
  await loadTasks();
}

async function loadWorkflows() {
  const r = await signed("GET", "/v1/workflows");
  workflows = r.body.workflows || [];
  $("workflow").innerHTML = workflows.map((w) => `<option value="${w.id}">${w.name}</option>`).join("");
}

async function loadProjects() {
  const r = await signed("GET", `/v1/projects?principalId=${$("principal").value}`);
  projects = r.body.projects || [];
  $("project").innerHTML = projects.map((p) => `<option value="${p.id}">${p.name}</option>`).join("");
}

async function loadTasks() {
  const pid = $("project").value;
  const r = await signed("GET", `/v1/tasks?principalId=${$("principal").value}&projectId=${pid || ""}`);
  tasks = r.body.tasks || [];
  renderTasks();
}

$("btnSave").onclick = () => {
  CFG.apiBase = $("apiBase").value.trim();
  CFG.secret = $("apiSecret").value.trim();
  localStorage.setItem("ext-workflow-cfg", JSON.stringify(CFG));
  notice("配置已保存——开始对接 qm", true);
};

$("btnLoad").onclick = async () => {
  try {
    await loadProjects();
    await loadAll();
    notice("已加载流程与任务（签名认证成功）", true);
  } catch (e) {
    notice("加载失败：" + e.message, false);
  }
};

$("btnCreate").onclick = async () => {
  const title = $("taskTitle").value.trim();
  if (!title) return notice("请填写任务标题", false);
  const r = await signed("POST", "/v1/tasks", { principalId: $("principal").value, projectId: $("project").value, title, workflowId: $("workflow").value });
  if (r.status < 300) {
    $("createNotice").className = "notice ok";
    $("createNotice").textContent = "✅ 任务已创建——流程已启动";
    $("taskTitle").value = "";
    await loadTasks();
  } else {
    $("createNotice").className = "notice err";
    $("createNotice").textContent = "创建失败：" + JSON.stringify(r.body).slice(0, 120);
  }
};

let modalAction = null;
function openModal(title, meta, action) {
  modalAction = action;
  $("modalTitle").textContent = title;
  $("modalMeta").textContent = meta || "";
  $("modalText").value = "";
  $("modal").classList.remove("hidden");
}
$("btnCancel").onclick = () => $("modal").classList.add("hidden");
$("btnCloseX").onclick = () => $("modal").classList.add("hidden");
$("modal").addEventListener("click", (e) => { if (e.target.id === "modal") $("modal").classList.add("hidden"); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("modal").classList.add("hidden"); });
$("btnConfirm").onclick = async () => {
  const text = $("modalText").value.trim();
  $("modal").classList.add("hidden");
  if (!text) return notice("请填写内容", false);
  await modalAction(text);
};

async function openAdvance(id) {
  const t = tasks.find((x) => x.id === id);
  const stepName = t?.steps?.find((s) => s.id === t.currentStep)?.name || t.currentStep;
  const agentReview = t?.steps?.find((s) => s.id === t.currentStep)?.agentReview;
  openModal(`推进环节：${stepName}${agentReview ? "（本环节需 agent 审核）" : ""}`, `${t?.title} · 当前：${stepName} · 负责人：${t?.currentAssignee || "—"}`, async (conclusion) => {
    if (agentReview) {
      const opinion = await requestAgentReview(t, stepName, conclusion);
      notice(opinion.startsWith("⚠️") ? opinion : `🤖 agent 审核意见：${opinion.slice(0, 60)}…（确认推进）`, true);
    }
    const r = await signed("POST", `/v1/tasks/${id}/advance`, { principalId: $("principal").value, step: t.currentStep, conclusion });
    notice(r.status < 300 ? "✅ 已推进——下一环节" : "推进失败：" + JSON.stringify(r.body).slice(0, 120), r.status < 300);
    await loadTasks();
  });
}

async function requestAgentReview(task, stepName, material) {
  const pid = $("project").value;
  const threadRef = task.threadRef || `web:${$("principal").value}:task-${task.id.slice(0, 8)}`;
  const scopeId = `group:web-project-${pid}`;
  const text = `请审核任务「${task.title}」当前环节【${stepName}】的材料，给出审核意见（结论/待办/风险），请用中文回复：\n${material.slice(0, 1500)}`;
  const r = await signed("POST", "/v1/turn", { text, model: "deepseek-v4-flash", scopeId, threadRef });
  if (r.status >= 300) return "⚠️ agent 请求失败：" + JSON.stringify(r.body).slice(0, 100);
  for (let i = 0; i < 24; i++) {
    await new Promise((res) => setTimeout(res, 5000));
    const s = await signed("GET", `/v1/sessions`);
    const found = (s.body.sessions || []).find((x) => x.threadRef === threadRef);
    if (!found) continue;
    const det = await signed("GET", `/v1/sessions/${found.id}`);
    const entries = det.body.entries || [];
    for (let j = entries.length - 1; j >= 0; j--) {
      const e = entries[j];
      const txt = e?.payload?.text || "";
      if (!txt) continue;
      const isWeb = e.type === "tool_call" && e.payload?.tool === "web";
      const isZh = e.type === "assistant" && /[\u4e00-\u9fff]/.test(txt);
      if (isWeb || isZh) return txt.slice(0, 400);
    }
  }
  return "⚠️ agent 审核超时——可继续推进";
}

function openReturn(id) {
  const t = tasks.find((x) => x.id === id);
  const stepName = t?.steps?.find((s) => s.id === t.currentStep)?.name || t.currentStep;
  openModal(`退回任务`, `${t?.title} · 当前：${stepName}`, async (reason) => {
    const prev = t?.steps?.map((s) => s.id).indexOf(t.currentStep);
    const toStep = prev > 0 ? t.steps[prev - 1].id : t.steps?.[0]?.id;
    const r = await signed("POST", `/v1/tasks/${id}/return`, { principalId: $("principal").value, toStep, reason });
    notice(r.status < 300 ? "✅ 已退回" : "退回失败：" + JSON.stringify(r.body).slice(0, 120), r.status < 300);
    await loadTasks();
  });
}

async function decide(id, approved) {
  const r = await signed("POST", `/v1/tasks/${id}/decide`, { principalId: $("principal").value, approved });
  notice(r.status < 300 ? `✅ 已${approved ? "通过" : "拒绝"}` : "决定失败：" + JSON.stringify(r.body).slice(0, 120), r.status < 300);
  await loadTasks();
}
