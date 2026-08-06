import { randomUUID } from "node:crypto";
import { createKeyedQueue } from "../util/async.ts";
import { createMemoryMap, type DurableMap } from "../persistence/durable-map.ts";

export const APPROVAL_STEPS = [
  "filing",
  "survey",
  "chief_review",
  "handoff",
  "qualification",
  "final_review",
  "done",
] as const;
export type ApprovalStep = (typeof APPROVAL_STEPS)[number];

export const STEP_ASSIGNEES: Partial<Record<ApprovalStep, string>> = {
  filing: "kance-manager",
  survey: "kance-surveyor",
  chief_review: "kance-chief",
  qualification: "zhili-agent",
  final_review: "zhili-chief",
};

export type TaskStatus = "in_review" | "approved" | "rejected" | "returned";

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
  action: "created" | "advanced" | "returned" | "approved" | "rejected" | "archived";
  at: number;
  by: string;
  note?: string;
}

export interface BusinessTask {
  id: string;
  projectId: string;
  title: string;
  status: TaskStatus;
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
  create(input: CreateTaskInput): Promise<BusinessTask | null>;
  advance(
    id: string,
    actorId: string,
    input: { step: ApprovalStep; conclusion: string; packet?: Partial<HandoffPacket> },
  ): Promise<TaskMutation>;
  returnTask(id: string, actorId: string, input: { toStep: ApprovalStep; reason: string }): Promise<TaskMutation>;
  decide(id: string, actorId: string, input: { approve: boolean; reason: string }): Promise<TaskMutation>;
  setArchived(id: string, actorId: string, archived: boolean): Promise<TaskMutation>;
}

function nextStep(step: ApprovalStep): ApprovalStep | null {
  const index = APPROVAL_STEPS.indexOf(step);
  if (index < 0 || index >= APPROVAL_STEPS.length - 1) return null;
  return APPROVAL_STEPS[index + 1]!;
}

export function createBusinessTaskStore(
  backing: DurableMap<BusinessTask> = createMemoryMap<BusinessTask>(),
  opts: { now?: () => number; id?: () => string } = {},
): BusinessTaskStore {
  const now = opts.now ?? Date.now;
  const nextId = opts.id ?? randomUUID;
  const queue = createKeyedQueue<string>();
  const withLock = <T>(id: string, fn: () => Promise<T>): Promise<T> => queue(id, fn);

  function freshTask(input: CreateTaskInput): BusinessTask {
    const step: ApprovalStep = "filing";
    const at = now();
    const id = nextId();
    return {
      id,
      projectId: input.projectId,
      title: input.title,
      status: "in_review",
      currentStep: step,
      currentAssignee: STEP_ASSIGNEES[step] ?? null,
      stepConclusions: {},
      handoffPackets: {},
      threadRef: input.threadRef ?? `web:${input.actorId}:task-${id.slice(0, 8)}`,
      history: [{ step, assignee: input.actorId, action: "created", at, by: input.actorId }],
      archived: false,
      createdAt: at,
      updatedAt: at,
    };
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

    async create(input) {
      if (!input.projectId || !input.title.trim()) return null;
      const task = freshTask(input);
      await backing.put(task.id, task);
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
          const expected = APPROVAL_STEPS.indexOf(task.currentStep);
          if (expected < 0 || APPROVAL_STEPS[expected] !== input.step) {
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
          const next = nextStep(input.step);
          if (!next || next === "done") {
            task.status = "approved";
            task.currentAssignee = null;
            task.history.push({ step: input.step, assignee: actorId, action: "approved", at: now(), by: actorId });
          } else {
            task.currentStep = next;
            task.currentAssignee = STEP_ASSIGNEES[next] ?? null;
            task.history.push({ step: input.step, assignee: actorId, action: "advanced", at: now(), by: actorId });
          }
          task.updatedAt = now();
          outcome = { status: "ok", task: { ...task } };
          return task;
        });
        return outcome;
      });
    },

    async returnTask(id, actorId, input) {
      return withLock(id, async () => {
        if (!backing.update) return { status: "not_found" };
        let outcome: TaskMutation = { status: "not_found" };
        await backing.update(id, (task) => {
          if (!task) return task;
          if (!APPROVAL_STEPS.includes(input.toStep)) {
            outcome = { status: "bad_request", message: "unknown step" };
            return task;
          }
          task.status = "returned";
          task.currentStep = input.toStep;
          task.currentAssignee = STEP_ASSIGNEES[input.toStep] ?? null;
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
