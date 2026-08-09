import { html, nothing, type TemplateResult } from "lit";
import { t } from "../../chassis/src/i18n.ts";
import { api } from "./core-bridge";
import { errMessage } from "../../chassis/src/errors";

export interface WorkflowStepView {
  id: string;
  name: string;
  assignee?: string;
  agentReview?: boolean;
  parallel?: Array<{ branch: string; steps: Array<{ id: string; name: string; assignee?: string; agentReview?: boolean }> }>;
}

export interface WorkflowView {
  id: string;
  name: string;
  steps: WorkflowStepView[];
  builtin?: boolean;
}

export interface WorkflowManager {
  refreshWorkflows(): Promise<void>;
  workflowsView(): TemplateResult;
  workflowList: WorkflowView[];
}

export function createWorkflowManager(refreshView: () => void): WorkflowManager {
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
    refreshView();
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
    refreshView();
  }

  async function saveWorkflowEdit(): Promise<void> {
    if (!editingWorkflow || !editYaml.trim()) return;
    try {
      await api("/api/workflows", { method: "POST", body: JSON.stringify({ yaml: editYaml }) });
      editingWorkflow = null;
      editYaml = "";
      workflowNotice = null;
      await refreshWorkflows();
    } catch (error) {
      workflowNotice = errMessage(error, t("保存失败"));
      refreshView();
    }
  }

  async function addWorkflow(): Promise<void> {
    if (!workflowYaml.trim()) return;
    try {
      await api("/api/workflows", { method: "POST", body: JSON.stringify({ yaml: workflowYaml }) });
      workflowYaml = "";
      workflowNotice = null;
      await refreshWorkflows();
    } catch (error) {
      workflowNotice = errMessage(error, t("添加工作流失败"));
      refreshView();
    }
  }

  async function removeWorkflow(id: string): Promise<void> {
    try {
      await api(`/api/workflows/${encodeURIComponent(id)}`, { method: "DELETE" });
      workflowNotice = null;
      await refreshWorkflows();
    } catch (error) {
      workflowNotice = errMessage(error, t("删除失败"));
      refreshView();
    }
  }

  function workflowsView(): TemplateResult {
    if (editingWorkflow) {
      return html`<div class="workflows-wrap">
          <div class="workflow-edit">
            <label>${t("编辑流程")}: ${editingWorkflow.name}（${editingWorkflow.id}）</label>
            <textarea .value=${editYaml} @input=${(e: Event) => { editYaml = (e.target as HTMLTextAreaElement).value; refreshView(); }}></textarea>
            <div class="dialog-btns">
              <button class="btn primary" type="button" @click=${() => void saveWorkflowEdit()}>${t("保存")}</button>
              <button class="btn" type="button" @click=${() => { editingWorkflow = null; refreshView(); }}>${t("取消")}</button>
            </div>
          </div>
        </div>`;
    }
    return html`<div class="workflows-wrap">
      <div class="workflows-toolbar">
        <textarea
          .value=${workflowYaml}
          @input=${(e: Event) => { workflowYaml = (e.target as HTMLTextAreaElement).value; refreshView(); }}
          placeholder=${t("粘贴 YAML 工作流定义（id/name/steps/assignee/agentReview）…")}
        ></textarea>
        <button class="btn primary" type="button" @click=${() => void addWorkflow()} .disabled=${!workflowYaml.trim()}>${t("注册工作流")}</button>
      </div>
      ${workflowNotice ? html`<div class="notice error">${workflowNotice}</div>` : nothing}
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

  return { refreshWorkflows, workflowsView, get workflowList() { return workflowList; } };
}
