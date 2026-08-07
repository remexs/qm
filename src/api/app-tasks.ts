import type { BusinessTaskStore, TaskMutation } from "../tasks/business-task.ts";

import type { AppDeps } from "./app-types.ts";
import { projectScopeId } from "../projects/project-store.ts";
import { DEFAULT_WORKFLOW_ID, type WorkflowDefinition, type WorkflowStore } from "../tasks/workflow.ts";

export interface CreateTaskMethodInput {
  projectId: string;
  title: string;
  workflowId?: string;
}

export function createTaskMethods(
  deps: AppDeps,
): {
  createTask(
    principalId: string,
    input: CreateTaskMethodInput,
  ): Promise<BusinessTaskStore extends never ? never : Awaited<ReturnType<BusinessTaskStore["create"]>> | null>;
  listTasks(
    principalId: string,
    filter: { projectId?: string; assignee?: string; archived?: boolean },
  ): Promise<Awaited<ReturnType<BusinessTaskStore["list"]>>>;
  getTask(
    id: string,
    principalId: string,
  ): Promise<Awaited<ReturnType<BusinessTaskStore["get"]>> | null>;
  advanceTask(
    id: string,
    principalId: string,
    input: { step: Parameters<BusinessTaskStore["advance"]>[2]["step"]; conclusion: string; packet?: object },
  ): Promise<TaskMutation>;
  returnTask(
    id: string,
    principalId: string,
    input: { toStep: Parameters<BusinessTaskStore["returnTask"]>[2]["toStep"]; reason: string },
  ): Promise<TaskMutation>;
  decideTask(
    id: string,
    principalId: string,
    input: { approve: boolean; reason: string },
  ): Promise<TaskMutation>;
  archiveTask(id: string, principalId: string, archived: boolean): Promise<TaskMutation>;
  listWorkflows(): Promise<Awaited<ReturnType<WorkflowStore["list"]>>>;
  putWorkflow(definition: WorkflowDefinition): Promise<WorkflowDefinition | null>;
  deleteWorkflow(id: string): Promise<boolean>;
} {
  async function canAccessTask(
    id: string,
    principalId: string,
  ): Promise<{ ok: true; projectId: string } | { ok: false }> {
    const task = await deps.businessTasks?.get(id);
    if (!task) return { ok: false };
    const project = await deps.projects?.get(task.projectId);
    if (!project || !project.memberIds.includes(principalId)) return { ok: false };
    return { ok: true, projectId: task.projectId };
  }

  async function isProjectMember(projectId: string, principalId: string): Promise<boolean> {
    const project = await deps.projects?.get(projectId);
    return Boolean(project && project.memberIds.includes(principalId));
  }

  return {
    async createTask(principalId, input) {
      if (!(await isProjectMember(input.projectId, principalId))) return null;
      if (!deps.businessTasks) return null;
      const workflow = await deps.workflows?.get(input.workflowId ?? DEFAULT_WORKFLOW_ID);
      if (!workflow) return null;
      const task = await deps.businessTasks.create({ ...input, actorId: principalId, workflowId: workflow.id }, workflow);
      if (task && deps.sessions) {
        try {
          const session = await deps.sessions.getOrCreateByThread(
            task.threadRef,
            "dm",
            projectScopeId(task.projectId),
            undefined,
            "web",
          );
          await deps.sessions.updateTitle(session.id, task.title);
          const project = await deps.projects?.get(task.projectId);
          for (const memberId of project?.memberIds ?? [principalId]) {
            await deps.sessions.addParticipant(session.id, memberId).catch(() => void 0);
          }
          const { lease } = await deps.sessions.acquireLease(session.id, "fork");
          if (lease) {
            try {
              await deps.sessions.append(lease, {
                type: "system",
                payload: { kind: "task_created", text: `任务「${task.title}」已创建，当前环节：${task.currentStep}` },
                scopeLabel: session.scopeId,
              });
            } finally {
              await deps.sessions.releaseLease(lease);
            }
          }
        } catch {
          void 0;
        }
      }
      return task;
    },

    async listTasks(principalId, filter) {
      if (!deps.businessTasks) return [];
      if (filter.projectId && !(await isProjectMember(filter.projectId, principalId))) return [];
      return deps.businessTasks.list(filter);
    },

    async getTask(id, principalId) {
      const access = await canAccessTask(id, principalId);
      return access.ok ? deps.businessTasks!.get(id) : null;
    },

    async advanceTask(id, principalId, input) {
      const access = await canAccessTask(id, principalId);
      if (!access.ok) return { status: "forbidden" as const };
      return deps.businessTasks!.advance(id, principalId, input);
    },

    async returnTask(id, principalId, input) {
      const access = await canAccessTask(id, principalId);
      if (!access.ok) return { status: "forbidden" as const };
      return deps.businessTasks!.returnTask(id, principalId, input);
    },

    async decideTask(id, principalId, input) {
      const access = await canAccessTask(id, principalId);
      if (!access.ok) return { status: "forbidden" as const };
      return deps.businessTasks!.decide(id, principalId, input);
    },

    async archiveTask(id, principalId, archived) {
      const access = await canAccessTask(id, principalId);
      if (!access.ok) return { status: "forbidden" as const };
      return deps.businessTasks!.setArchived(id, principalId, archived);
    },

    async listWorkflows() {
      return deps.workflows ? deps.workflows.list() : [];
    },

    async putWorkflow(definition) {
      if (!deps.workflows) return null;
      await deps.workflows.put(definition);
      return definition;
    },

    async deleteWorkflow(id) {
      return deps.workflows ? deps.workflows.delete(id) : false;
    },
  };
}
