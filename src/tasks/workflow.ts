import { parse as parseYaml } from "yaml";

export interface WorkflowStep {
  id: string;
  name: string;
  assignee?: string;
  agentReview: boolean;
}

export interface WorkflowDefinition {
  id: string;
  name: string;
  steps: WorkflowStep[];
  finalAction: "auto-approve" | "approve-or-reject";
}

export interface WorkflowStore {
  get(id: string): Promise<WorkflowDefinition | undefined>;
  list(): Promise<WorkflowDefinition[]>;
  put(definition: WorkflowDefinition): Promise<void>;
  delete(id: string): Promise<boolean>;
}

export const DEFAULT_WORKFLOW_ID = "site-approval";

export const BUILTIN_WORKFLOWS: readonly WorkflowDefinition[] = [
  {
    id: "site-approval",
    name: "工地审批",
    steps: [
      { id: "filing", name: "备案", assignee: "kance-manager", agentReview: true },
      { id: "survey", name: "现场勘察", assignee: "kance-surveyor", agentReview: true },
      { id: "chief_review", name: "部长审批", assignee: "kance-chief", agentReview: true },
      { id: "handoff", name: "转治理部", agentReview: false },
      { id: "qualification", name: "资质审核", assignee: "zhili-agent", agentReview: true },
      { id: "final_review", name: "最终审批", assignee: "zhili-chief", agentReview: true },
    ],
    finalAction: "auto-approve",
  },
  {
    id: "purchase-approval",
    name: "采购审批",
    steps: [
      { id: "request", name: "采购申请", assignee: "purchase-requester", agentReview: true },
      { id: "dept_review", name: "部门审核", assignee: "dept-manager", agentReview: true },
      { id: "finance_review", name: "财务审核", assignee: "finance-manager", agentReview: true },
      { id: "ceo_approval", name: "CEO 审批", assignee: "ceo", agentReview: true },
    ],
    finalAction: "approve-or-reject",
  },
];

function cleanStep(value: unknown): WorkflowStep | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const id = typeof v.id === "string" ? v.id.trim() : "";
  if (!id) return null;
  return {
    id,
    name: typeof v.name === "string" && v.name.trim() ? v.name.trim() : id,
    ...(typeof v.assignee === "string" && v.assignee.trim() ? { assignee: v.assignee.trim() } : {}),
    agentReview: v.agentReview !== false,
  };
}

export function parseWorkflowYaml(source: string): WorkflowDefinition | null {
  let parsed: unknown;
  try {
    parsed = parseYaml(source);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const raw = parsed as Record<string, unknown>;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!id || !name || !Array.isArray(raw.steps)) return null;
  const steps = raw.steps.map(cleanStep).filter((s): s is WorkflowStep => s !== null);
  if (!steps.length) return null;
  return {
    id,
    name,
    steps,
    finalAction: raw.finalAction === "approve-or-reject" ? "approve-or-reject" : "auto-approve",
  };
}

export function workflowFromJson(value: unknown): WorkflowDefinition | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!id || !name || !Array.isArray(raw.steps)) return null;
  const steps = raw.steps.map(cleanStep).filter((s): s is WorkflowStep => s !== null);
  if (!steps.length) return null;
  return {
    id,
    name,
    steps,
    finalAction: raw.finalAction === "approve-or-reject" ? "approve-or-reject" : "auto-approve",
  };
}

export function createWorkflowStore(backing: { get(id: string): Promise<WorkflowDefinition | null>; all(): Promise<WorkflowDefinition[]>; put(id: string, value: WorkflowDefinition): Promise<void>; delete(id: string): Promise<void> }): WorkflowStore {
  return {
    async get(id) {
      const stored = await backing.get(id);
      if (stored) return stored;
      return BUILTIN_WORKFLOWS.find((w) => w.id === id);
    },
    async list() {
      const stored = await backing.all();
      const ids = new Set(stored.map((w) => w.id));
      return [...BUILTIN_WORKFLOWS.filter((w) => !ids.has(w.id)), ...stored];
    },
    async put(definition) {
      await backing.put(definition.id, definition);
    },
    async delete(id) {
      if (BUILTIN_WORKFLOWS.some((w) => w.id === id)) return false;
      const existing = await backing.get(id);
      if (!existing) return false;
      await backing.delete(id);
      return true;
    },
  };
}
