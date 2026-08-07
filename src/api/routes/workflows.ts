import { sendJson } from "../http.ts";
import { isObj } from "./shared.ts";
import { type ApiCtx, type Route } from "./route.ts";
import { parseWorkflowYaml } from "../../tasks/workflow.ts";

async function listWorkflows(ctx: ApiCtx): Promise<void> {
  return sendJson(ctx.res, 200, { workflows: await ctx.app.listWorkflows() });
}

async function putWorkflow(ctx: ApiCtx): Promise<void> {
  const body = isObj(ctx.body) ? ctx.body : {};
  const yaml = typeof body.yaml === "string" ? body.yaml.trim() : "";
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!yaml && !name) return sendJson(ctx.res, 400, { error: "bad_request", message: "yaml or name required" });
  const definition = yaml ? parseWorkflowYaml(yaml) : null;
  if (!definition) return sendJson(ctx.res, 400, { error: "bad_request", message: "invalid workflow definition" });
  const saved = await ctx.app.putWorkflow(definition);
  return saved ? sendJson(ctx.res, 201, { workflow: saved }) : sendJson(ctx.res, 400, { error: "bad_request" });
}

async function deleteWorkflow(ctx: ApiCtx): Promise<void> {
  const id = ctx.params.id!;
  if (!id || id.includes("/")) return sendJson(ctx.res, 404, { error: "not_found" });
  const deleted = await ctx.app.deleteWorkflow(id);
  return deleted ? sendJson(ctx.res, 200, { ok: true }) : sendJson(ctx.res, 400, { error: "bad_request", message: "builtin workflows cannot be deleted" });
}

export const workflowRoutes: ReadonlyArray<Route<ApiCtx>> = [
  { method: "GET", path: "/v1/workflows", auth: "either", handle: listWorkflows },
  { method: "POST", path: "/v1/workflows", auth: "either", handle: putWorkflow },
  { method: "DELETE", path: "/v1/workflows/:id", auth: "either", handle: deleteWorkflow },
];
