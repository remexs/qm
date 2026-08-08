import { html, nothing, render, type TemplateResult } from "lit";
import { t } from "../../chassis/src/i18n.ts";
import { Archive, ArrowRight, Plus, RotateCcw, X } from "lucide";
import { api } from "./core-bridge";
import { errMessage } from "../../chassis/src/errors";
import { icon } from "./ui";
import { ensureContexts, contextsState } from "./contexts";
import { appState, switchView } from "./shell";

const APPROVAL_STEPS = ["filing", "survey", "chief_review", "handoff", "qualification", "final_review", "done"];
const STEP_LABELS: Record<string, string> = {
  filing: t("备案"),
  survey: t("勘察"),
  chief_review: t("部长审批"),
  handoff: t("转治理部"),
  qualification: t("资质审核"),
  final_review: t("最终审批"),
  done: t("完成"),
};
const STATUS_LABELS: Record<string, string> = {
  in_review: t("审批中"),
  approved: t("已通过"),
  rejected: t("已驳回"),
  returned: t("已退回"),
  branching: t("分支中"),
};

export interface TaskView {
  id: string;
  projectId: string;
  title: string;
  workflowId?: string;
  parentId?: string;
  branch?: string;
  steps?: Array<{ id: string; name: string; assignee?: string; agentReview?: boolean; parallel?: Array<{ branch: string; steps: Array<{ id: string; name: string; assignee?: string; agentReview?: boolean }> }> }>;
  status: string;
  currentStep: string;
  currentAssignee: string | null;
  stepConclusions: Record<string, string>;
  handoffPackets: Record<string, { conclusion?: string; todos?: string[]; risks?: string[] }>;
  history: Array<{ step: string; assignee: string; action: string; at: number; note?: string }>;
  archived: boolean;
}

let taskList: TaskView[] = [];
let selectedProjectId: string | null = null;
let selectedTaskId: string | null = null;
let taskNotice: string | null = null;
let creatingTask = false;
let newTaskTitle = "";
let selectedWorkflowId: string | null = null;
let advancingTask: { id: string; step: string } | null = null;
let advanceConclusion = "";
let returningTask: { id: string; step: string } | null = null;
let returnReason = "";
let viewMode: "list" | "board" = "board";
let viewTab: "flow" | "mine" | "workflows" = "flow";
interface WorkflowView {
  id: string;
  name: string;
  steps: Array<{ id: string; name: string; assignee?: string; agentReview?: boolean; parallel?: Array<{ branch: string; steps: Array<{ id: string; name: string; assignee?: string; agentReview?: boolean }> }> }>;
  builtin?: boolean;
}
let workflowList: WorkflowView[] = [];
let workflowYaml = "";
let workflowNotice: string | null = null;
let editingWorkflow: WorkflowView | null = null;
let editYaml = "";

async function refreshWorkflows(): Promise<void> {
  try {
    const d = await api<{ workflows: WorkflowView[] }>("/api/workflows");
    workflowList = d.workflows ?? [];
  } catch (error) {
    workflowNotice = errMessage(error, t("加载工作流失败"));
  }
}

function workflowToYaml(w: WorkflowView): string {
  return `id: ${w.id}
name: ${w.name}
steps:
${w.steps
  .map((s) => {
    const base = `  - id: ${s.id}
    name: ${s.name}
    ${s.assignee ? `assignee: ${s.assignee}` : `assignee: ""`}
    agentReview: ${s.agentReview}`;
    if (s.parallel?.length) {
      return `${base}
    parallel:
${s.parallel
  .map(
    (b) =>
      `      - branch: ${b.branch}
        steps:
${b.steps
  .map(
    (ss) =>
      `          - id: ${ss.id}
            name: ${ss.name}
            ${ss.assignee ? `assignee: ${ss.assignee}` : `assignee: ""`}
            agentReview: ${ss.agentReview}`,
  )
  .join("\n")}`,
  )
  .join("\n")}`;
    }
    return base;
  })
  .join("\n")}
finalAction: auto-approve`;
}

function startEditWorkflow(w: WorkflowView): void {
  editingWorkflow = w;
  editYaml = workflowToYaml(w);
  drawTasksPage();
}

async function saveWorkflowEdit(): Promise<void> {
  if (!editingWorkflow || !editYaml.trim()) return;
  try {
    await api("/api/workflows", { method: "POST", body: JSON.stringify({ yaml: editYaml }) });
    editingWorkflow = null;
    editYaml = "";
    await refreshWorkflows();
    drawTasksPage();
  } catch (error) {
    workflowNotice = errMessage(error, t("保存失败"));
    drawTasksPage();
  }
}

async function addWorkflow(): Promise<void> {
  if (!workflowYaml.trim()) return;
  try {
    await api("/api/workflows", { method: "POST", body: JSON.stringify({ yaml: workflowYaml }) });
    workflowYaml = "";
    workflowNotice = null;
    await refreshWorkflows();
    drawTasksPage();
  } catch (error) {
    workflowNotice = errMessage(error, t("添加工作流失败"));
    drawTasksPage();
  }
}

async function removeWorkflow(id: string): Promise<void> {
  try {
    await api(`/api/workflows/${encodeURIComponent(id)}`, { method: "DELETE" });
    await refreshWorkflows();
    drawTasksPage();
  } catch (error) {
    workflowNotice = errMessage(error, t("删除失败"));
    drawTasksPage();
  }
}
let agentReviewing = false;
let reviewStartedAt = 0;
const conversationCache = new Map<string, Array<{ role: string; text: string; at: number }>>();
let conversationLoading = false;

async function refreshTasks(): Promise<void> {
  if (!selectedProjectId) {
    taskList = [];
    return;
  }
  try {
    const result = await api<{ tasks: TaskView[] }>(`/api/tasks?projectId=${encodeURIComponent(selectedProjectId)}`);
    taskList = result.tasks ?? [];
  } catch (error) {
    taskNotice = errMessage(error, t("加载任务失败"));
  }
}

async function openTask(id: string): Promise<void> {
  selectedTaskId = id;
  taskNotice = null;
  drawTasksPage();
}

function selectedTask(): TaskView | undefined {
  return taskList.find((task) => task.id === selectedTaskId);
}

async function createTask(): Promise<void> {
  if (!selectedProjectId) return;
  const input = document.querySelector(".task-dialog input") as HTMLInputElement | null;
  const title = (input?.value ?? newTaskTitle).trim();
  if (!title) return;
  try {
    await api("/api/tasks", { method: "POST", body: JSON.stringify({ projectId: selectedProjectId, title, workflowId: selectedWorkflowId ?? undefined }) });
    newTaskTitle = "";
    selectedWorkflowId = null;
    creatingTask = false;
    await refreshTasks();
    drawTasksPage();
  } catch (error) {
    taskNotice = errMessage(error, t("创建任务失败"));
    drawTasksPage();
  }
}

async function advanceTask(): Promise<void> {
  if (!advancingTask) return;
  const ta = document.querySelector(".task-dialog textarea") as HTMLTextAreaElement | null;
  const conclusion = (ta?.value ?? advanceConclusion).trim();
  if (!conclusion) return;
  try {
    await api(`/api/tasks/${advancingTask.id}/advance`, {
      method: "POST",
      body: JSON.stringify({ step: advancingTask.step, conclusion }),
    });
    advancingTask = null;
    advanceConclusion = "";
    await refreshTasks();
    drawTasksPage();
  } catch (error) {
    taskNotice = errMessage(error, t("推进失败"));
    drawTasksPage();
  }
}

async function returnTask(): Promise<void> {
  if (!returningTask) return;
  const input = document.querySelector(".task-dialog input") as HTMLInputElement | null;
  const reason = (input?.value ?? returnReason).trim();
  if (!reason) return;
  try {
    await api(`/api/tasks/${returningTask.id}/return`, {
      method: "POST",
      body: JSON.stringify({ toStep: returningTask.step, reason }),
    });
    returningTask = null;
    returnReason = "";
    await refreshTasks();
    drawTasksPage();
  } catch (error) {
    taskNotice = errMessage(error, t("退回失败"));
    drawTasksPage();
  }
}

async function archiveTask(task: TaskView): Promise<void> {
  try {
    await api(`/api/tasks/${task.id}/archive`, {
      method: "POST",
      body: JSON.stringify({ archived: !task.archived }),
    });
    await refreshTasks();
    drawTasksPage();
  } catch (error) {
    taskNotice = errMessage(error, t("归档失败"));
    drawTasksPage();
  }
}

function stepBar(task: TaskView): TemplateResult {
  const steps = task.steps?.length ? task.steps : APPROVAL_STEPS.map((id) => ({ id, name: STEP_LABELS[id] ?? id }));
  return html`<div class="task-steps">
    ${steps.map((step) => {
      const idx = steps.findIndex((s) => s.id === step.id);
      const curIdx = steps.findIndex((s) => s.id === task.currentStep);
      const done = idx < curIdx || task.status === "approved";
      const current = idx === curIdx && task.status !== "approved";
      let marker = "○";
      if (done) marker = "✓";
      else if (current) marker = "●";
      return html`<span class="task-step ${done ? "done" : ""} ${current ? "current" : ""}" title=${step.name ?? step.id}>
        ${marker}
      </span>`;
    })}
  </div>`;
}

function taskCard(task: TaskView): TemplateResult {
  return html`<button class="task-card ${task.archived ? "archived" : ""}" type="button" @click=${() => void openTask(task.id)}>
    <div class="task-card-head">
      <span class="task-title">${task.title}</span>
      <span class="task-status ${task.status}">${STATUS_LABELS[task.status] ?? task.status}</span>
    </div>
    <div class="task-card-meta">
      <span>${t("环节")}: ${STEP_LABELS[task.currentStep] ?? task.currentStep}</span>
      <span>${t("负责人")}: ${task.currentAssignee ?? "—"}</span>
    </div>
    ${stepBar(task)}
  </button>`;
}

function actionButtons(task: TaskView): TemplateResult {
  if (task.status !== "in_review" && task.status !== "returned") return nothing;
  return html`<button class="btn primary" type="button" @click=${() => { advancingTask = { id: task.id, step: task.currentStep }; advanceConclusion = ""; agentReviewing = false; drawTasksPage(); }}>
      ${icon(ArrowRight, 16)}${t("推进环节")}
    </button>
    <button class="btn" type="button" @click=${() => { returningTask = { id: task.id, step: task.currentStep }; returnReason = ""; drawTasksPage(); }}>
      ${icon(RotateCcw, 16)}${t("退回")}
    </button>`;
}

function parallelSection(task: TaskView): TemplateResult {
  if (task.parentId) return nothing;
  const parallelStep = task.steps?.find((s) => s.parallel?.length);
  if (!parallelStep?.parallel?.length) return nothing;
  const children = taskList.filter((t) => t.parentId === task.id);
  const done = children.filter((t) => t.status === "approved").length;
  return html`<div class="task-branch-section">
      <h4>${t("并行分支")}: ${parallelStep.name}（${done}/${children.length}）</h4>
      <div class="task-branch-list">
        ${children.map(
          (child) => html`<button class="task-branch-card ${child.status === "approved" ? "done" : ""}" type="button" @click=${() => void openTask(child.id)}>
            <span class="task-branch-name">${child.branch}</span>
            <span class="task-branch-meta">${STEP_LABELS[child.currentStep] ?? child.currentStep} · ${child.currentAssignee ?? "—"} · ${STATUS_LABELS[child.status] ?? child.status}</span>
          </button>`,
        )}
      </div>
    </div>`;
}

function detailView(task: TaskView): TemplateResult {
  const history = [...task.history].reverse();
  return html`<div class="task-detail">
    <div class="task-detail-head">
      <h3>${task.title}</h3>
      <span class="task-status ${task.status}">${STATUS_LABELS[task.status] ?? task.status}</span>
      <div class="task-detail-actions">
        <button class="icon-btn" type="button" title=${task.archived ? t("Unarchive") : t("Archive")} @click=${() => void archiveTask(task)}>
          ${icon(Archive, 18)}
        </button>
        <button class="icon-btn" type="button" title=${t("Close")} @click=${() => { selectedTaskId = null; drawTasksPage(); }}>
          ${icon(X, 18)}
        </button>
      </div>
    </div>
    <div class="task-detail-meta">
      <span>${t("当前环节")}: <strong>${STEP_LABELS[task.currentStep] ?? task.currentStep}</strong></span>
      <span>${t("负责人")}: <strong>${task.currentAssignee ?? "—"}</strong></span>
    </div>
    ${stepBar(task)}
    ${parallelSection(task)}
    <div class="task-actions">
      ${task.status === "branching"
        ? html`<div class="task-branch-wait">${t("等待并行子任务完成…")}</div>`
        : actionButtons(task)}
    </div>
    ${advancingTask?.id === task.id
      ? html`<div class="task-dialog">
          <label>${t("推进")}: ${STEP_LABELS[advancingTask.step] ?? advancingTask.step} → ${nextStepLabel(task, advancingTask.step)}</label>
          ${agentReviewing
            ? html`<div class="agent-reviewing">
                <span>${t("agent 审核中…")}</span> <span class="agent-review-elapsed"></span>
                <div class="agent-review-progress"><div class="agent-review-progress-bar"></div></div>
              </div>`
            : nothing}
          <textarea .value=${advanceConclusion} @input=${(e: Event) => { advanceConclusion = (e.target as HTMLTextAreaElement).value; drawTasksPage(); }} placeholder=${t("先填写本环节处理内容/材料，再请求 agent 审核；agent 意见自动填入后可修改")}></textarea>
          <div class="dialog-btns">
            <button class="btn" type="button" @click=${() => void requestAgentReview(task)} .disabled=${agentReviewing}>${t("请求 agent 审核")}</button>
            <button class="btn primary" type="button" @click=${() => void advanceTask()}>${t("确认推进")}</button>
            <button class="btn" type="button" @click=${() => { advancingTask = null; drawTasksPage(); }}>${t("取消")}</button>
          </div>
        </div>`
      : nothing}
    ${returningTask?.id === task.id
      ? html`<div class="task-dialog">
          <label>${t("退回至")}</label>
          <select .value=${returningTask.step} @change=${(e: Event) => { returningTask!.step = (e.target as HTMLSelectElement).value; drawTasksPage(); }}>
            ${(task.steps?.length ? task.steps : APPROVAL_STEPS.map((id) => ({ id, name: STEP_LABELS[id] ?? id }))).map((s) => html`<option value=${s.id} .selected=${s.id === returningTask!.step}>${s.name ?? s.id}</option>`)}
          </select>
          <input .value=${returnReason} @input=${(e: Event) => { returnReason = (e.target as HTMLInputElement).value; drawTasksPage(); }} placeholder=${t("退回原因")} />
          <div class="dialog-btns">
            <button class="btn primary" type="button" @click=${() => void returnTask()}>${t("确认退回")}</button>
            <button class="btn" type="button" @click=${() => { returningTask = null; drawTasksPage(); }}>${t("取消")}</button>
          </div>
        </div>`
      : nothing}
    <h4>${t("各环节结论")}</h4>
    ${(task.steps?.length ? task.steps : APPROVAL_STEPS.map((id) => ({ id, name: STEP_LABELS[id] ?? id }))).map((step) => {
      const conclusion = task.stepConclusions[step.id];
      const packet = task.handoffPackets[step.id];
      if (!conclusion && !packet) return nothing;
      return html`<div class="task-conclusion">
        <strong>${step.name ?? step.id}</strong>
        <p>${conclusion ?? packet?.conclusion ?? "—"}</p>
        ${packet?.todos?.length ? html`<div class="task-todos">${t("待办")}: ${packet.todos.join("；")}</div>` : nothing}
        ${packet?.risks?.length ? html`<div class="task-risks">${t("风险")}: ${packet.risks.join("；")}</div>` : nothing}
      </div>`;
    })}
    <h4>${t("历史对话记录")}</h4>
    ${conversationSection(task)}
    <h4>${t("流转历史")}</h4>
    <div class="task-history">
      ${history.map((h) => html`<div class="history-row">
        <span class="history-action ${h.action}">${h.action}</span>
        <span>${h.assignee}</span>
        <span>${STEP_LABELS[h.step] ?? h.step}</span>
        ${h.note ? html`<span class="history-note">${h.note}</span>` : nothing}
        <span class="history-time">${new Date(h.at).toLocaleString()}</span>
      </div>`)}
    </div>
  </div>`;
}

async function requestAgentReview(task: TaskView): Promise<void> {
  agentReviewing = true;
  reviewStartedAt = Date.now();
  drawTasksPage();
  const interval = setInterval(() => {
    if (!agentReviewing) {
      clearInterval(interval);
      return;
    }
    const el = document.querySelector(".agent-review-elapsed");
    if (el) el.textContent = `${t("已等待")} ${Math.round((Date.now() - reviewStartedAt) / 1000)}s`;
  }, 1000);
  try {
    const scopeId = `group:web-project-${task.projectId}`;
    const ta = document.querySelector(".task-dialog textarea") as HTMLTextAreaElement | null;
    const material = (ta?.value ?? advanceConclusion).trim();
    const msg = material
      ? `请审核任务「${task.title}」当前环节【${STEP_LABELS[task.currentStep] ?? task.currentStep}】的以下材料，给出审核意见（结论/待办/风险），请用中文回复：\n${material.slice(0, 1500)}`
      : `请审核任务「${task.title}」当前环节【${STEP_LABELS[task.currentStep] ?? task.currentStep}】，给出审核意见（结论/待办/风险），请用中文回复，作为本环节交接依据。`;
    let before = 0;
    try {
      const sessions0 = await api<{ sessions: Array<{ id: string; threadRef: string }> }>("/api/sessions");
      const found0 = sessions0.sessions?.find((s) => s.threadRef === task.threadRef);
      if (found0) {
        const det0 = await api<{ entries: Array<{ type: string }> }>(`/api/sessions/${found0.id}`);
        before = (det0.entries ?? []).length;
      }
    } catch {
      void 0;
    }
    await api("/api/turn", {
      method: "POST",
      body: JSON.stringify({ text: msg, model: "deepseek-v4-flash", scopeId, threadRef: task.threadRef }),
    });
    const deadline = Date.now() + 240000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5000));
      try {
        const sessions = await api<{ sessions: Array<{ id: string; threadRef: string }> }>("/api/sessions");
        const found = sessions.sessions?.find((s) => s.threadRef === task.threadRef);
        if (!found) continue;
        const det = await api<{ entries: Array<{ type: string; payload?: { text?: string; tool?: string; action?: string } }> }>(`/api/sessions/${found.id}`);
        const entries = det.entries ?? [];
        if (entries.length > before) {
          for (let i = entries.length - 1; i >= before; i--) {
            const e = entries[i];
            const t = e?.payload?.text ?? "";
            if (!t) continue;
            const isWebPost = e.type === "tool_call" && e.payload?.tool === "web" && e.payload?.action === "post";
            const isChineseAssistant = e.type === "assistant" && /[\u4e00-\u9fff]/.test(t) && !/^Replied/i.test(t);
            if (isWebPost || isChineseAssistant) {
              advanceConclusion = t.replace(/^(Replied[^\n]*|已回复) —?\s*/, "").slice(0, 800);
              break;
            }
          }
          before = entries.length;
        }
      } catch {
        void 0;
      }
    }
  } catch {
    void 0;
  } finally {
    agentReviewing = false;
    drawTasksPage();
  }
}

async function loadConversation(task: TaskView): Promise<void> {
  conversationLoading = true;
  drawTasksPage();
  try {
    const sessions = await api<{ sessions: Array<{ id: string; threadRef: string }> }>("/api/sessions");
    const found = sessions.sessions?.find((s) => s.threadRef === task.threadRef);
    if (!found) return;
    const det = await api<{ entries: Array<{ type: string; payload?: { text?: string; tool?: string; action?: string }; createdAt?: number }> }>(
      `/api/sessions/${found.id}`,
    );
    conversationCache.set(
      task.id,
      (det.entries ?? [])
        .filter(
          (e) =>
            e.type === "user" ||
            (e.type === "tool_call" && e.payload?.tool === "web" && e.payload?.action === "post"),
        )
        .map((e) => {
          const text = e.payload?.text ?? "";
          if (e.type === "user") {
            const m = /<message[^>]*>([\s\S]*?)<\/message>/.exec(text);
            return {
              role: "user",
              text: (m ? m[1].trim() : text).replace(/^(Replied in thread|已回复) —?\s*/, ""),
              at: e.createdAt ?? 0,
            };
          }
          return { role: "agent", text, at: e.createdAt ?? 0 };
        }),
    );
  } catch {
    void 0;
  } finally {
    conversationLoading = false;
    drawTasksPage();
  }
}

function conversationSection(task: TaskView): TemplateResult {
  if (conversationLoading) return html`<div class="empty-state">${t("加载对话记录…")}</div>`;
  const entries = conversationCache.get(task.id);
  if (entries?.length) return html`<div class="task-conversation">${entries.map(conversationRow)}</div>`;
  return html`<button class="btn" type="button" @click=${() => void loadConversation(task)}>${t("加载对话记录")}</button>`;
}

function conversationRow(m: { role: string; text: string; at: number }): TemplateResult {
  return html`<div class="conv-row ${m.role}">
    <span class="conv-role">${m.role === "user" ? t("经办人") : t("Agent")}</span>
    <span class="conv-text">${m.text}</span>
    ${m.at ? html`<span class="conv-time">${new Date(m.at).toLocaleString()}</span>` : nothing}
  </div>`;
}

function boardView(): TemplateResult {
  const columns = [
    { key: "filing", label: t("备案") },
    { key: "survey", label: t("勘察") },
    { key: "chief_review", label: t("部长审批") },
    { key: "handoff", label: t("转治理部") },
    { key: "qualification", label: t("资质审核") },
    { key: "final_review", label: t("最终审批") },
    { key: "approved", label: t("已通过") },
    { key: "returned", label: t("已退回") },
  ];
  return html`<div class="task-board">
    ${columns.map((col) => {
      const colTasks = tasksForColumn(col.key);
      return html`<div class="board-col">
        <div class="board-col-head"><span>${col.label}</span><span class="board-count">${colTasks.length}</span></div>
        <div class="board-col-body">
          ${colTasks.length
            ? colTasks.map(boardCard)
            : html`<div class="board-empty">—</div>`}
        </div>
      </div>`;
    })}
  </div>`;
}

function workflowsView(): TemplateResult {
  return html`<div class="workflows-wrap">
    <div class="workflows-toolbar">
      <textarea
        .value=${workflowYaml}
        @input=${(e: Event) => { workflowYaml = (e.target as HTMLTextAreaElement).value; drawTasksPage(); }}
        placeholder=${t("粘贴 YAML 工作流定义（id/name/steps/assignee/agentReview）…")}
      ></textarea>
      <button class="btn primary" type="button" @click=${() => void addWorkflow()} .disabled=${!workflowYaml.trim()}>${t("注册工作流")}</button>
    </div>
    ${workflowNotice ? html`<div class="notice error">${workflowNotice}</div>` : nothing}
    ${editingWorkflow
      ? html`<div class="workflow-edit">
          <label>${t("编辑流程")}: ${editingWorkflow.name}（${editingWorkflow.id}）</label>
          <textarea .value=${editYaml} @input=${(e: Event) => { editYaml = (e.target as HTMLTextAreaElement).value; drawTasksPage(); }}></textarea>
          <div class="dialog-btns">
            <button class="btn primary" type="button" @click=${() => void saveWorkflowEdit()}>${t("保存")}</button>
            <button class="btn" type="button" @click=${() => { editingWorkflow = null; drawTasksPage(); }}>${t("取消")}</button>
          </div>
        </div>`
      : nothing}
    <div class="workflow-list">
      ${workflowList.map(
        (w) => html`<div class="workflow-card">
          <div class="workflow-card-head">
            <strong>${w.name}</strong>
            <code>${w.id}</code>
            <button class="btn" type="button" @click=${() => startEditWorkflow(w)}>${t("编辑")}</button>
            <button class="btn" type="button" @click=${() => void removeWorkflow(w.id)}>${t("删除")}</button>
          </div>
          <div class="workflow-steps">
            ${w.steps.map(
              (s, i) =>
                s.parallel?.length
                  ? html`<span class="workflow-step-parallel" title=${s.parallel.map((b) => `${b.branch}: ${b.steps.map((ss) => ss.name).join(" → ")}`).join(" ║ ")}>${i + 1}. ${s.name} ⇄ ${s.parallel.map((b) => `${b.branch}(${b.steps.map((ss) => ss.name).join("→")})`).join(" ║ ")}${s.agentReview ? " 🤖" : ""}</span>`
                  : html`<span>${i + 1}. ${s.name}${s.assignee ? `（${s.assignee}）` : ""}${s.agentReview ? " 🤖" : ""}</span>`,
            )}
          </div>
        </div>`,
      )}
    </div>
  </div>`;
}

function listContentView(): TemplateResult {
  if (viewTab === "mine") return html`<div class="task-board-wrap mine">${mineBoard()}</div>`;
  if (viewMode === "board") return html`<div class="task-board-wrap">${boardView()}</div>`;
  return html`<div class="task-grid">
    ${taskList.length ? taskList.map(taskCard) : html`<div class="empty-state">${t("该项目暂无任务")}</div>`}
  </div>`;
}

function mineBoard(): TemplateResult {
  const me = appState.me?.user ?? "";
  const columns = [
    {
      key: "todo",
      label: t("我的待办"),
      tasks: taskList.filter((t) => t.currentAssignee === me && t.status === "in_review"),
    },
    {
      key: "doing",
      label: t("进行中"),
      tasks: taskList.filter(
        (t) =>
          t.currentAssignee === me &&
          t.status === "in_review" &&
          t.history?.some((h) => h.assignee === me && h.action === "advanced"),
      ),
    },
    {
      key: "done",
      label: t("已办"),
      tasks: taskList.filter((t) => t.history?.some((h) => h.assignee === me) && t.status !== "in_review"),
    },
    {
      key: "returned",
      label: t("已退回"),
      tasks: taskList.filter((t) => t.status === "returned" && t.currentAssignee === me),
    },
  ];
  return html`<div class="task-board mine">
    ${columns.map((col) => html`<div class="board-col">
      <div class="board-col-head"><span>${col.label}</span><span class="board-count">${col.tasks.length}</span></div>
      <div class="board-col-body">
        ${col.tasks.length ? col.tasks.map(boardCard) : html`<div class="board-empty">—</div>`}
      </div>
    </div>`)}
  </div>`;
}

function nextStepLabel(task: TaskView, step: string): string {
  const steps = task.steps?.length ? task.steps : APPROVAL_STEPS.map((id) => ({ id, name: STEP_LABELS[id] ?? id }));
  const idx = steps.findIndex((s) => s.id === step);
  const next = idx >= 0 ? steps[idx + 1] : undefined;
  return next ? (next.name ?? next.id) : t("完成");
}

function tasksForColumn(key: string): TaskView[] {
  if (key === "approved") return taskList.filter((t) => t.status === "approved");
  if (key === "returned") return taskList.filter((t) => t.status === "returned");
  return taskList.filter((t) => t.currentStep === key && t.status !== "approved" && t.status !== "returned");
}

function boardCard(task: TaskView): TemplateResult {
  return html`<button class="board-card" type="button" @click=${() => void openTask(task.id)}>
    <div class="board-card-title">${task.title}</div>
    <div class="board-card-meta">${t("负责人")}: ${task.currentAssignee ?? "—"}</div>
  </button>`;
}

function drawTasksPage(): void {
  if (appState.currentView !== "tasks" || !appState.mainEl) return;
  if (!tasksPageHost || tasksPageHost.parentElement !== appState.mainEl) {
    tasksPageHost = document.createElement("div");
    tasksPageHost.className = "pane tasks-page";
    appState.mainEl.replaceChildren(tasksPageHost);
  }
  const task = selectedTask();
  const content = html`
        <div class="tasks-toolbar">
          <select
            class="project-select"
            .value=${selectedProjectId ?? ""}
            @change=${(e: Event) => {
              selectedProjectId = (e.target as HTMLSelectElement).value || null;
              selectedTaskId = null;
              void refreshTasks().then(drawTasksPage);
            }}
          >
            <option value="">${t("选择项目…")}</option>
            ${contextsState.list.filter((c) => c.project?.id).map((c) => html`<option value=${c.project!.id} .selected=${c.project!.id === selectedProjectId}>${c.project!.name}</option>`)}
          </select>
          <button class="btn ${viewTab === "flow" ? "active" : ""}" type="button" @click=${() => { viewTab = "flow"; drawTasksPage(); }}>${t("任务流转")}</button>
          <button class="btn ${viewTab === "mine" ? "active" : ""}" type="button" @click=${() => { viewTab = "mine"; drawTasksPage(); }}>${t("我的任务")}</button>
          <button class="btn ${viewTab === "workflows" ? "active" : ""}" type="button" @click=${() => { viewTab = "workflows"; void refreshWorkflows().then(drawTasksPage); drawTasksPage(); }}>${t("流程管理")}</button>
          <button class="btn" type="button" @click=${() => { viewMode = viewMode === "list" ? "board" : "list"; drawTasksPage(); }}>
            ${viewMode === "list" ? t("看板") : t("列表")}
          </button>
          <button class="btn primary" type="button" @click=${() => { creatingTask = !creatingTask; newTaskTitle = ""; selectedWorkflowId = workflowList[0]?.id ?? "site-approval"; drawTasksPage(); }}>
            ${icon(Plus, 16)}${t("新建任务")}
          </button>
        </div>
        ${creatingTask
          ? html`<div class="task-dialog">
              <select class="project-select" @change=${(e: Event) => { selectedProjectId = (e.target as HTMLSelectElement).value || null; drawTasksPage(); }}>
                <option value="">${t("选择项目…")}</option>
                ${contextsState.list.filter((c) => c.project?.id).map((c) => html`<option value=${c.project!.id} .selected=${c.project!.id === selectedProjectId}>${c.project!.name}</option>`)}
              </select>
              <select class="workflow-select" @change=${(e: Event) => { selectedWorkflowId = (e.target as HTMLSelectElement).value || null; drawTasksPage(); }}>
                ${workflowList.map((w) => html`<option value=${w.id} .selected=${w.id === selectedWorkflowId}>${w.name}</option>`)}
              </select>
              <input .value=${newTaskTitle} @input=${(e: Event) => { newTaskTitle = (e.target as HTMLInputElement).value; drawTasksPage(); }} placeholder=${t("任务标题（如：XX工地审批）")} />
              <div class="dialog-btns">
                <button class="btn primary" type="button" @click=${() => void createTask()} .disabled=${!selectedProjectId || !newTaskTitle.trim()}>${t("创建")}</button>
                <button class="btn" type="button" @click=${() => { creatingTask = false; drawTasksPage(); }}>${t("取消")}</button>
              </div>
            </div>`
          : nothing}
        ${taskNotice ? html`<div class="notice error">${taskNotice}</div>` : nothing}
        ${viewTab === "workflows" ? workflowsView() : listContentView()}
      `;
  render(
    html`<div class="list-page-head">
        <h1 class="pane-title">${t("Tasks")}</h1>
      </div>
      ${content}
      ${task
        ? html`<div class="task-overlay" @click=${() => { selectedTaskId = null; drawTasksPage(); }}>
            <div class="task-modal" @click=${(e: Event) => e.stopPropagation()}>
              ${detailView(task)}
            </div>
          </div>`
        : nothing}
    </div>`,
    tasksPageHost,
  );
}

let tasksPageHost: HTMLDivElement | null = null;

export async function renderTasksPage(): Promise<void> {
  if (appState.currentView !== "tasks") return;
  void refreshWorkflows();
  await ensureContexts();
  const projects = contextsState.list.filter((c) => c.project?.id);
  if (projects.length && !selectedProjectId) selectedProjectId = projects[0]!.project!.id;
  drawTasksPage();
  await refreshTasks();
  drawTasksPage();
}

export function openTaskFromProject(projectId: string, taskId: string): void {
  selectedProjectId = projectId;
  selectedTaskId = taskId;
  switchView("tasks");
  void renderTasksPage();
}

export function resetTasksView(): void {
  selectedTaskId = null;
  taskNotice = null;
}
