import { parse as parseYaml } from "yaml";

export interface WorkflowBranch {
  branch: string;
  steps: WorkflowStep[];
}

export interface WorkflowStep {
  id: string;
  name: string;
  assignee?: string;
  agentReview: boolean;
  parallel?: WorkflowBranch[];
}

export interface WorkflowDefinition {
  id: string;
  name: string;
  steps: WorkflowStep[];
  finalAction: "auto-approve" | "approve-or-reject";
}

export interface WorkflowStore {
  get(id: string): Promise<WorkflowDefinition | null>;
  list(): Promise<WorkflowDefinition[]>;
  put(definition: WorkflowDefinition): Promise<void>;
  delete(id: string): Promise<boolean>;
}

export const DEFAULT_WORKFLOW_ID = "site-approval";

export const SEED_WORKFLOWS_YAML: readonly string[] = [
  `id: site-approval
name: 工地审批
steps:
  - id: filing
    name: 备案
    assignee: kance-manager
    agentReview: true
  - id: survey
    name: 现场勘察
    assignee: kance-surveyor
    agentReview: true
  - id: chief_review
    name: 部长审批
    assignee: kance-chief
    agentReview: true
  - id: handoff
    name: 转治理部
    agentReview: false
  - id: qualification
    name: 资质审核
    assignee: zhili-agent
    agentReview: true
  - id: final_review
    name: 最终审批
    assignee: zhili-chief
    agentReview: true
finalAction: auto-approve`,
  `id: purchase-approval
name: 采购审批
steps:
  - id: request
    name: 采购申请
    assignee: purchase-requester
    agentReview: true
  - id: dept_review
    name: 部门审核
    assignee: dept-manager
    agentReview: true
  - id: finance_review
    name: 财务审核
    assignee: finance-manager
    agentReview: true
  - id: ceo_approval
    name: CEO 审批
    assignee: ceo
    agentReview: true
finalAction: approve-or-reject`,
];

export function seedWorkflowsFromYaml(): WorkflowDefinition[] {
  return SEED_WORKFLOWS_YAML.map(parseWorkflowYaml).filter((w): w is WorkflowDefinition => w !== null);
}
function cleanStep(raw: unknown): WorkflowStep | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  const name = typeof r.name === "string" ? r.name.trim() : "";
  if (!id || !name) return null;
  const assignee = typeof r.assignee === "string" ? r.assignee : undefined;
  const agentReview = r.agentReview === true;
  let parallel: WorkflowBranch[] | undefined;
  if (Array.isArray(r.parallel)) {
    const branches = r.parallel
      .map((b) => {
        if (typeof b !== "object" || b === null) return null;
        const br = b as Record<string, unknown>;
        const branch = typeof br.branch === "string" ? br.branch.trim() : "";
        const steps = Array.isArray(br.steps) ? br.steps.map(cleanStep).filter((s): s is WorkflowStep => s !== null) : [];
        if (!branch || !steps.length) return null;
        return { branch, steps };
      })
      .filter((b): b is WorkflowBranch => b !== null);
    if (branches.length) parallel = branches;
  }
  return { id, name, assignee, agentReview, parallel };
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
      return backing.get(id);
    },
    async list() {
      return backing.all();
    },
    async put(definition) {
      await backing.put(definition.id, definition);
    },
    async delete(id) {
      const existing = await backing.get(id);
      if (!existing) return false;
      await backing.delete(id);
      return true;
    },
  };
}
