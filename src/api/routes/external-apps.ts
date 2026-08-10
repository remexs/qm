import { randomUUID } from "node:crypto";
import type { ApiCtx, Route } from "./route.ts";
import { sendJson } from "../http.ts";

interface ExternalAppRecord {
  name: string;
  url: string;
  description?: string;
  scope?: string;
  createdBy: string;
  createdAt: number;
}

async function createExternalApp(ctx: ApiCtx): Promise<void> {
  const { res, body } = ctx;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const url = typeof body?.url === "string" ? body.url.trim() : "";
  const description = typeof body?.description === "string" ? body.description.trim() : undefined;
  const scope = typeof body?.scope === "string" ? body.scope.trim() : undefined;
  const actor = ctx.capability?.actorId ?? ctx.actor?.p ?? "admin";
  if (!name || !url) return sendJson(res, 400, { error: "bad_request", message: "name and url required" });
  if (!/^https?:\/\//i.test(url)) return sendJson(res, 400, { error: "bad_request", message: "url must start with http(s)://" });
  const id = randomUUID();
  const record: ExternalAppRecord = { name, url, description, scope, createdBy: actor, createdAt: Date.now() };
  await ctx.deps.externalApps?.put(id, record);
  sendJson(res, 201, { app: { id, ...record } });
}

async function listExternalApps(ctx: ApiCtx): Promise<void> {
  const { res } = ctx;
  const rows = (await ctx.deps.externalApps?.entries()) ?? [];
  sendJson(res, 200, { apps: rows.map(([id, r]) => ({ id, ...r })) });
}

async function deleteExternalApp(ctx: ApiCtx): Promise<void> {
  const { res, params } = ctx;
  await ctx.deps.externalApps?.delete(params.id!);
  sendJson(res, 200, { ok: true });
}

export const externalAppRoutes: ReadonlyArray<Route<ApiCtx>> = [
  { method: "POST", path: "/v1/external-apps", auth: "either", handle: createExternalApp },
  { method: "GET", path: "/v1/external-apps", auth: "either", handle: listExternalApps },
  { method: "DELETE", path: "/v1/external-apps/:id", auth: "either", handle: deleteExternalApp },
];
