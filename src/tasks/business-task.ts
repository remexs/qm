import { randomUUID } from "node:crypto";
import { createKeyedQueue } from "../util/async.ts";
import { createMemoryMap, type DurableMap } from "../persistence/durable-map.ts";
import { type WorkflowBranch, type WorkflowDefinition, type WorkflowStep } from "./workflow.ts";

export type ApprovalStep = string;

export type TaskStatus = "in_review" | "approved" | "rejected" | "returned" | "archived" | "branching";

export interface HandoffPacket {
  step: ApprovalStep;
  assignee: string;
  conclusion: string;
  todos: string[];
  risks: string[];
  references: string[];
}

export interface TaskHistoryEntry {
  step: ApprovalStep;
  assignee: string;
  action: "created" | "advanced" | "returned" | "approved" | "rejected" | "archived" | "merged";
  at: number;
  by: string;
  note?: string;
}

export interface BusinessTask {
  id: string;
  projectId: string;
  title: string;
  status: TaskStatus;
  workflowId: string;
  parentId?: string;
  branch?: string;
  steps: WorkflowStep[];
  currentStep: ApprovalStep;
  currentAssignee: string | null;
  stepConclusions: Partial<Record<ApprovalStep, string>>;
  handoffPackets: Partial<Record<ApprovalStep, HandoffPacket>>;
  threadRef: string;
  history: TaskHistoryEntry[];
  archived: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface CreateTaskInput {
  projectId: string;
  title: string;
  actorId: string;
  workflowId?: string;
  threadRef?: string;
}

export type TaskMutation =
  | { status: "ok"; task: BusinessTask }
  | { status: "not_found" }
  | { status: "forbidden" }
  | { status: "bad_request"; message: string };

export interface TaskFilter {
  projectId?: string;
  assignee?: string;
  archived?: boolean;
  statuses?: readonly TaskStatus[];
}

export interface BusinessTaskStore {
  get(id: string): Promise<BusinessTask | null>;
  list(filter: TaskFilter): Promise<BusinessTask[]>;
  create(input: CreateTaskInput, workflow: WorkflowDefinition): Promise<BusinessTask | null>;
  advance(
    id: string,
    actorId: string,
    input: { step: ApprovalStep; conclusion: string; packet?: Partial<HandoffPacket> },
  ): Promise<TaskMutation>;
  returnTask(id: string, actorId: string, input: { toStep: ApprovalStep; reason: string }): Promise<TaskMutation>;
  decide(id: string, actorId: string, input: { approve: boolean; reason: string }): Promise<TaskMutation>;
  setArchived(id: string, actorId: string, archived: boolean): Promise<TaskMutation>;
}

function nextStep(steps: readonly WorkflowStep[], step: ApprovalStep): WorkflowStep | null {
  const index = steps.findIndex((s) => s.id === step);
  if (index < 0 || index >= steps.length - 1) return null;
  return steps[index + 1]!;
}

export function createBusinessTaskStore(
  backing: DurableMap<BusinessTask> = createMemoryMap<BusinessTask>(),
  opts: { now?: () => number; id?: () => string } = {},
): BusinessTaskStore {
  const now = opts.now ?? Date.now;
  const nextId = opts.id ?? randomUUID;
  const queue = createKeyedQueue<string>();
  const withLock = <T>(id: string, fn: () => Promise<T>): Promise<T> => queue(id, fn);

  function freshTask(input: CreateTaskInput, workflow: WorkflowDefinition): BusinessTask {
    const at = now();
    const id = nextId();
    const steps = workflow.steps.map((s) => ({ ...s }));
    const step = steps[0]!.id;
    return {
      id,
      projectId: input.projectId,
      title: input.title,
      workflowId: workflow.id,
      steps,
      status: "in_review",
      currentStep: step,
      currentAssignee: steps[0]!.assignee ?? null,
      stepConclusions: {},
      handoffPackets: {},
      threadRef: input.threadRef ?? `web:${input.actorId}:task-${id.slice(0, 8)}`,
      history: [{ step, assignee: input.actorId, action: "created", at, by: input.actorId }],
      archived: false,
      createdAt: at,
      updatedAt: at,
    };
  }

  function freshChildTask(parent: BusinessTask, branch: WorkflowBranch, input: CreateTaskInput): BusinessTask {
    const at = now();
    const id = nextId();
    const steps = branch.steps.map((s) => ({ ...s }));
    return {
      id,
      projectId: parent.projectId,
      title: `${parent.title}｜${branch.branch}`,
      workflowId: parent.workflowId,
      parentId: parent.id,
      branch: branch.branch,
      steps,
      status: "in_review",
      currentStep: steps[0]!.id,
      currentAssignee: steps[0]!.assignee ?? null,
      stepConclusions: {},
      handoffPackets: {},
      threadRef: `web:${input.actorId}:task-${id.slice(0, 8)}`,
      history: [{ step: steps[0]!.id, assignee: input.actorId, action: "created", at, by: input.actorId }],
      archived: false,
      createdAt: at,
      updatedAt: at,
    };
  }

  async function checkMerge(parentId: string): Promise<void> {
    const parent = await backing.get(parentId);
    if (!parent || parent.status !== "branching") return;
    const children = (await backing.all()).filter((t) => t.parentId === parentId);
    if (children.length && children.every((t) => t.status === "approved")) {
      const next = nextStep(parent.steps, parent.currentStep);
      if (next) {
        parent.status = "in_review";
        parent.currentStep = next.id;
        parent.currentAssignee = next.assignee ?? null;
        parent.history.push({ step: next.id, assignee: "merge", action: "merged", at: now(), by: "merge" });
        parent.updatedAt = now();
        await backing.put(parent.id, parent);
      }
    }
  }

  return {
    async get(id) {
      return backing.get(id);
    },

    async list(filter) {
      const all = await backing.all();
      return all
        .filter((task) => {
          if (filter.projectId !== undefined && task.projectId !== filter.projectId) return false;
          if (filter.assignee !== undefined && task.currentAssignee !== filter.assignee) return false;
          if (filter.archived !== undefined && task.archived !== filter.archived) return false;
          if (filter.statuses && !filter.statuses.includes(task.status)) return false;
          return true;
        })
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async create(input, workflow) {
      if (!input.projectId || !input.title.trim() || !workflow?.steps?.length) return null;
      const task = freshTask(input, workflow);
      await backing.put(task.id, task);
      for (const step of task.steps) {
        if (step.parallel?.length) {
          for (const branch of step.parallel) {
            const child = freshChildTask(task, branch, input);
            await backing.put(child.id, child);
          }
        }
      }
      return task;
    },

    async advance(id, actorId, input) {
      return withLock(id, async () => {
        if (!backing.update) return { status: "not_found" };
        let outcome: TaskMutation = { status: "not_found" };
        await backing.update(id, (task) => {
          if (!task) return task;
          if (task.status !== "in_review" && task.status !== "returned") {
            outcome = { status: "bad_request", message: `task is ${task.status}` };
            return task;
          }
          if (task.currentStep !== input.step) {
            outcome = { status: "bad_request", message: `step mismatch: expected ${task.currentStep}` };
            return task;
          }
          const packet: HandoffPacket = {
            step: input.step,
            assignee: actorId,
            conclusion: input.conclusion,
            todos: input.packet?.todos ?? [],
            risks: input.packet?.risks ?? [],
            references: input.packet?.references ?? [],
          };
          task.stepConclusions[input.step] = input.conclusion;
          task.handoffPackets[input.step] = packet;
          if (task.status === "returned") task.status = "in_review";
          const next = nextStep(task.steps, input.step);
          const finalAction = task.steps.length && task.steps[task.steps.length - 1]!.id === input.step ? "approve-or-reject" : null;
          const finishByAdvance = !next || finalAction === null || (task.steps.length === 1 && finalAction !== "approve-or-reject");
          if (finishByAdvance && !next) {
            task.status = "approved";
            task.currentAssignee = null;
            task.history.push({ step: input.step, assignee: actorId, action: "approved", at: now(), by: actorId });
            if (task.parentId) void checkMerge(task.parentId);
          } else if (next && !next.parallel?.length) {
            task.currentStep = next.id;
            task.currentAssignee = next.assignee ?? null;
            task.history.push({ step: input.step, assignee: actorId, action: "advanced", at: now(), by: actorId });
          } else if (next?.parallel?.length) {
            task.currentStep = next.id;
            task.currentAssignee = null;
            task.status = "branching";
            task.history.push({ step: next.id, assignee: actorId, action: "advanced", at: now(), by: actorId });
            void checkMerge(task.id);
          } else {
            task.status = "approved";
            task.currentAssignee = null;
            task.history.push({ step: input.step, assignee: actorId, action: "approved", at: now(), by: actorId });
          }
          task.updatedAt = now();
          outcome = { status: "ok", task: { ...task } };
          return task;
        });
        const result = outcome as TaskMutation;
        if (result.status === "ok" && result.task.parentId && result.task.status === "approved") {
          await checkMerge(result.task.parentId);
        }
        return outcome;
      });
    },

    async returnTask(id, actorId, input) {
      return withLock(id, async () => {
        if (!backing.update) return { status: "not_found" };
        let outcome: TaskMutation = { status: "not_found" };
        await backing.update(id, (task) => {
          if (!task) return task;
          const target = task.steps.find((s) => s.id === input.toStep);
          if (!target) {
            outcome = { status: "bad_request", message: "unknown step" };
            return task;
          }
          task.status = "returned";
          task.currentStep = input.toStep;
          task.currentAssignee = target.assignee ?? null;
          task.history.push({
            step: input.toStep,
            assignee: actorId,
            action: "returned",
            at: now(),
            by: actorId,
            note: input.reason,
          });
          task.updatedAt = now();
          outcome = { status: "ok", task: { ...task } };
          return task;
        });
        return outcome;
      });
    },

    async decide(id, actorId, input) {
      return withLock(id, async () => {
        if (!backing.update) return { status: "not_found" };
        let outcome: TaskMutation = { status: "not_found" };
        await backing.update(id, (task) => {
          if (!task) return task;
          if (task.status !== "in_review" || task.currentStep !== "final_review") {
            outcome = { status: "bad_request", message: "only in_review at final_review can be decided" };
            return task;
          }
          task.status = input.approve ? "approved" : "rejected";
          task.currentAssignee = null;
          task.history.push({
            step: task.currentStep,
            assignee: actorId,
            action: input.approve ? "approved" : "rejected",
            at: now(),
            by: actorId,
            note: input.reason,
          });
          task.updatedAt = now();
          outcome = { status: "ok", task: { ...task } };
          return task;
        });
        return outcome;
      });
    },

    async setArchived(id, actorId, archived) {
      return withLock(id, async () => {
        if (!backing.update) return { status: "not_found" };
        let outcome: TaskMutation = { status: "not_found" };
        await backing.update(id, (task) => {
          if (!task) return task;
          task.archived = archived;
          task.history.push({ step: task.currentStep, assignee: actorId, action: "archived", at: now(), by: actorId });
          task.updatedAt = now();
          outcome = { status: "ok", task: { ...task } };
          return task;
        });
        return outcome;
      });
    },
  };
}
