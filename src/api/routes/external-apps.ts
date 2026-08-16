import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { ApiCtx, Route } from "./route.ts";
import { sendJson } from "../http.ts";
import type { ExternalAppKeyRecord } from "../deps.ts";

interface ExternalAppRecord {
  name: string;
  url: string;
  description?: string;
  scope?: string;
  createdBy: string;
  createdAt: number;
}

async function createExternalApp(ctx: ApiCtx): Promise<void> {
  const { res } = ctx;
  const body = (ctx.body ?? {}) as Record<string, unknown>;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const url = typeof body?.url === "string" ? body.url.trim() : "";
  const description = typeof body?.description === "string" ? body.description.trim() : undefined;
  const scope = typeof body?.scope === "string" ? body.scope.trim() : undefined;
  const actor = ctx.capability?.actorId ?? ctx.actor?.p ?? "admin";
  if (!name || !url) return sendJson(res, 400, { error: "bad_request", message: "name and url required" });
  if (!/^https?:\/\//i.test(url)) return sendJson(res, 400, { error: "bad_request", message: "url must start with http(s)://" });
  const existing = (await ctx.deps.externalApps?.entries()) ?? [];
  const dup = existing.find(([, r]) => r.url === url || (r.name === name && name !== ""));
  if (dup) return sendJson(res, 409, { error: "duplicate", message: "an external app with this URL or name already exists", app: { id: dup[0], ...dup[1] } });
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


async function createAppKey(ctx: ApiCtx): Promise<void> {
  const { res, params } = ctx;
  const body = (ctx.body ?? {}) as Record<string, unknown>;
  const app = await ctx.deps.externalApps?.get(params.id!);
  if (!app) return sendJson(res, 404, { error: "not_found", message: "external app not found" });
  const scope = typeof body?.scope === "string" ? body.scope.trim() : undefined;
  const actorId = typeof body?.actorId === "string" ? body.actorId.trim() : undefined;
  const actor = ctx.capability?.actorId ?? ctx.actor?.p ?? "admin";
  const raw = `ext_${randomBytes(24).toString("base64url")}`;
  const id = keyHash(raw);
  const record: ExternalAppKeyRecord = { appId: params.id!, scope, actorId, createdBy: actor, createdAt: Date.now(), revoked: false };
  await ctx.deps.externalAppKeys?.put(id, record);
  sendJson(res, 201, { key: raw, appId: params.id, scope, actorId, label: app.name });
}

async function listAppKeys(ctx: ApiCtx): Promise<void> {
  const { res } = ctx;
  const rows = (await ctx.deps.externalAppKeys?.entries()) ?? [];
  sendJson(res, 200, { keys: rows.map(([id, r]) => ({ id, appId: r.appId, scope: r.scope ?? null, createdBy: r.createdBy, createdAt: r.createdAt, revoked: r.revoked })) });
}

async function revokeAppKey(ctx: ApiCtx): Promise<void> {
  const { res, params } = ctx;
  const record = await ctx.deps.externalAppKeys?.get(params.id!);
  if (!record) return sendJson(res, 404, { error: "not_found" });
  await ctx.deps.externalAppKeys?.put(params.id!, { ...record, revoked: true });
  sendJson(res, 200, { ok: true });
}

async function resolveExternalKey(ctx: ApiCtx): Promise<{ appId: string; scope?: string; actorId?: string } | null> {
  const raw = bearer(ctx);
  if (!raw || !raw.startsWith("ext_")) return null;
  const record = await ctx.deps.externalAppKeys?.get(keyHash(raw));
  if (!record || record.revoked) return null;
  return { appId: record.appId, scope: record.scope, actorId: record.actorId };
}

function keyHash(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function bearer(ctx: ApiCtx): string | null {
  const raw = ctx.req.headers["authorization"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || !value.startsWith("Bearer ")) return null;
  return value.slice("Bearer ".length).trim() || null;
}

export { resolveExternalKey, bearer as authBearerOf };

export const externalAppRoutes: ReadonlyArray<Route<ApiCtx>> = [
  { method: "POST", path: "/v1/external-apps", auth: "either", handle: createExternalApp },
  { method: "GET", path: "/v1/external-apps", auth: "either", handle: listExternalApps },
  { method: "DELETE", path: "/v1/external-apps/:id", auth: "either", handle: deleteExternalApp },
  { method: "POST", path: "/v1/external-apps/:id/key", auth: "either", handle: createAppKey },
  { method: "GET", path: "/v1/external-apps/keys", auth: "either", handle: listAppKeys },
  { method: "DELETE", path: "/v1/external-apps/keys/:id", auth: "either", handle: revokeAppKey },
];
