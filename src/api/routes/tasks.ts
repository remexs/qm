import { sendJson } from "../http.ts";
import { isObj } from "./shared.ts";
import { type ApiCtx, type Route } from "./route.ts";

function capabilityPrincipal(ctx: ApiCtx, requested: string): string | null {
  if (!ctx.capability) return requested;
  if (requested && requested !== ctx.capability.actorId) {
    sendJson(ctx.res, 404, { error: "not_found" });
    return null;
  }
  return ctx.capability.actorId;
}

let externalKeyActor: string | null = null;

function externalKeyPrincipal(ctx: ApiCtx): string | null {
  const raw = ctx.req.headers["authorization"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || !value.startsWith("Bearer ext_")) return null;
  externalKeyActor = null;
  return null;
}

async function resolveExternalKeyActor(ctx: ApiCtx, requested: string): Promise<string | null> {
  const raw = ctx.req.headers["authorization"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || !value.startsWith("Bearer ext_")) return null;
  const { resolveExternalKey } = await import("./external-apps.ts");
  const key = await resolveExternalKey(ctx);
  if (!key) {
    sendJson(ctx.res, 401, { error: "unauthorized", message: "invalid external app key" });
    return null;
  }
  return key.actorId || requested;
}

async function listTasks(ctx: ApiCtx): Promise<void> {
  const requested = (ctx.url.searchParams.get("principalId") ?? "").trim();
  const principalId = capabilityPrincipal(ctx, requested);
  if (principalId === null) return;
  if (!principalId) return sendJson(ctx.res, 400, { error: "bad_request", message: "principalId required" });
  const projectId = ctx.url.searchParams.get("projectId") ?? undefined;
  const assignee = ctx.url.searchParams.get("assignee") ?? undefined;
  const archived = ctx.url.searchParams.get("archived");
  const tasks = await ctx.app.listTasks(principalId, {
    projectId: projectId || undefined,
    assignee: assignee || undefined,
    archived: archived === null ? undefined : archived === "1" || archived === "true",
  });
  return sendJson(ctx.res, 200, { tasks });
}

async function createTask(ctx: ApiCtx): Promise<void> {
  const body = isObj(ctx.body) ? ctx.body : {};
  const requested = typeof body.principalId === "string" ? body.principalId.trim() : "";
  const principalId = ctx.req.headers["authorization"]?.toString().startsWith("Bearer ext_")
    ? await resolveExternalKeyActor(ctx, requested)
    : capabilityPrincipal(ctx, requested);
  if (principalId === null) return;
  const projectId = typeof body.projectId === "string" ? body.projectId.trim() : "";
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const workflowId = typeof body.workflowId === "string" ? body.workflowId.trim() : undefined;
  if (!principalId || !projectId || !title)
    return sendJson(ctx.res, 400, { error: "bad_request", message: "principalId, projectId and title required" });
  const task = await ctx.app.createTask(principalId, { projectId, title, workflowId });
  return task ? sendJson(ctx.res, 201, { task }) : sendJson(ctx.res, 403, { error: "forbidden" });
}

async function getTask(ctx: ApiCtx): Promise<void> {
  const requested = (ctx.url.searchParams.get("principalId") ?? "").trim();
  const principalId = capabilityPrincipal(ctx, requested);
  if (principalId === null) return;
  if (!principalId) return sendJson(ctx.res, 400, { error: "bad_request", message: "principalId required" });
  const task = await ctx.app.getTask(ctx.params.id!, principalId);
  return task ? sendJson(ctx.res, 200, { task }) : sendJson(ctx.res, 404, { error: "not_found" });
}

async function advanceTask(ctx: ApiCtx): Promise<void> {
  const body = isObj(ctx.body) ? ctx.body : {};
  const principalId = capabilityPrincipal(ctx, typeof body.principalId === "string" ? body.principalId : "");
  if (principalId === null) return;
  const step = typeof body.step === "string" ? body.step : "";
  const conclusion = typeof body.conclusion === "string" ? body.conclusion : "";
  if (!principalId || !step || !conclusion) {
    return sendJson(ctx.res, 400, { error: "bad_request", message: "principalId, step and conclusion required" });
  }
  const packet = isObj(body.packet)
    ? {
        todos: Array.isArray(body.packet.todos) ? body.packet.todos.filter((v): v is string => typeof v === "string") : [],
        risks: Array.isArray(body.packet.risks) ? body.packet.risks.filter((v): v is string => typeof v === "string") : [],
        references: Array.isArray(body.packet.references)
          ? body.packet.references.filter((v): v is string => typeof v === "string")
          : [],
      }
    : undefined;
  const outcome = await ctx.app.advanceTask(ctx.params.id!, principalId, { step: step as never, conclusion, packet });
  if (outcome.status === "not_found") return sendJson(ctx.res, 404, { error: "not_found" });
  if (outcome.status === "bad_request") return sendJson(ctx.res, 400, { error: "bad_request", message: outcome.message });
  if (outcome.status === "forbidden") return sendJson(ctx.res, ctx.capability ? 404 : 403, { error: "forbidden" });
  if (outcome.status === "ok") return sendJson(ctx.res, 200, { task: outcome.task });
  return sendJson(ctx.res, 400, { error: "bad_request" });
}

async function returnTask(ctx: ApiCtx): Promise<void> {
  const body = isObj(ctx.body) ? ctx.body : {};
  const principalId = capabilityPrincipal(ctx, typeof body.principalId === "string" ? body.principalId : "");
  if (principalId === null) return;
  const toStep = typeof body.toStep === "string" ? body.toStep : "";
  const reason = typeof body.reason === "string" ? body.reason : "";
  if (!principalId || !toStep) {
    return sendJson(ctx.res, 400, { error: "bad_request", message: "principalId and toStep required" });
  }
  const outcome = await ctx.app.returnTask(ctx.params.id!, principalId, { toStep: toStep as never, reason });
  if (outcome.status === "not_found") return sendJson(ctx.res, 404, { error: "not_found" });
  if (outcome.status === "bad_request") return sendJson(ctx.res, 400, { error: "bad_request", message: outcome.message });
  if (outcome.status === "ok") return sendJson(ctx.res, 200, { task: outcome.task });
  return sendJson(ctx.res, 403, { error: "forbidden" });
}

async function decideTask(ctx: ApiCtx): Promise<void> {
  const body = isObj(ctx.body) ? ctx.body : {};
  const principalId = capabilityPrincipal(ctx, typeof body.principalId === "string" ? body.principalId : "");
  if (principalId === null) return;
  if (!principalId) return sendJson(ctx.res, 400, { error: "bad_request", message: "principalId required" });
  const approve = body.approve === true;
  const reason = typeof body.reason === "string" ? body.reason : "";
  const outcome = await ctx.app.decideTask(ctx.params.id!, principalId, { approve, reason });
  if (outcome.status === "not_found") return sendJson(ctx.res, 404, { error: "not_found" });
  if (outcome.status === "bad_request") return sendJson(ctx.res, 400, { error: "bad_request", message: outcome.message });
  if (outcome.status === "ok") return sendJson(ctx.res, 200, { task: outcome.task });
  return sendJson(ctx.res, 403, { error: "forbidden" });
}

async function archiveTask(ctx: ApiCtx): Promise<void> {
  const body = isObj(ctx.body) ? ctx.body : {};
  const principalId = capabilityPrincipal(ctx, typeof body.principalId === "string" ? body.principalId : "");
  if (principalId === null) return;
  if (!principalId) return sendJson(ctx.res, 400, { error: "bad_request", message: "principalId required" });
  const archived = body.archived !== false;
  const outcome = await ctx.app.archiveTask(ctx.params.id!, principalId, archived);
  if (outcome.status === "not_found") return sendJson(ctx.res, 404, { error: "not_found" });
  if (outcome.status === "ok") return sendJson(ctx.res, 200, { task: outcome.task });
  return sendJson(ctx.res, 403, { error: "forbidden" });
}

export const taskRoutes: ReadonlyArray<Route<ApiCtx>> = [
  { method: "GET", path: "/v1/tasks", auth: "either", handle: listTasks },
  { method: "POST", path: "/v1/tasks", auth: "either", handle: createTask },
  { method: "GET", path: "/v1/tasks/:id", auth: "either", handle: getTask },
  { method: "POST", path: "/v1/tasks/:id/advance", auth: "either", handle: advanceTask },
  { method: "POST", path: "/v1/tasks/:id/return", auth: "either", handle: returnTask },
  { method: "POST", path: "/v1/tasks/:id/decide", auth: "either", handle: decideTask },
  { method: "POST", path: "/v1/tasks/:id/archive", auth: "either", handle: archiveTask },
];
