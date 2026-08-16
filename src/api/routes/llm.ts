import { createHash, randomBytes } from "node:crypto";
import type { ApiCtx, Route } from "./route.ts";
import { sendJson } from "../http.ts";
import { errMessage } from "../../util/errors.ts";
import { resolveModel } from "../../model/pi-models.ts";
import type { LlmCallUsage } from "../../sessions/session-store.ts";
import type { ScopeId } from "../../types.ts";
import type { LlmApiKeyRecord, LlmBudgetRecord } from "../deps.ts";

interface ModelEndpoint {
  baseUrl: string;
  apiKey: string | null;
  input: number;
  output: number;
}

async function resolveEndpoint(ctx: ApiCtx, modelId: string): Promise<ModelEndpoint | null> {
  const custom = (await ctx.deps.customProviders?.enabled()) ?? [];
  const runtime = custom.find((p) => p.models.some((m) => m.id === modelId));
  if (runtime) {
    const m = runtime.models.find((x) => x.id === modelId)!;
    const key = await ctx.deps.modelCredentials?.resolve(runtime.id as never);
    return { baseUrl: runtime.baseUrl, apiKey: key ?? null, input: m.input ?? 0, output: m.output ?? 0 };
  }
  const builtin = resolveModel(modelId);
  if (!builtin) return null;
  const key = await ctx.deps.modelCredentials?.resolve(builtin.provider as never);
  return { baseUrl: builtin.baseUrl, apiKey: key ?? null, input: builtin.cost?.input ?? 0, output: builtin.cost?.output ?? 0 };
}

async function chatCompletion(ctx: ApiCtx): Promise<void> {
  const { res, body, url, req } = ctx;
  if (!isObj(body) || typeof body.model !== "string" || !Array.isArray(body.messages)) {
    return sendJson(res, 400, { error: "bad_request", message: "model and messages required" });
  }
  const endpoint = await resolveEndpoint(ctx, body.model);
  if (!endpoint || !endpoint.apiKey) {
    return sendJson(res, 400, { error: "unknown_model", message: `model ${body.model} is not configured` });
  }
  const bearer = authBearer(req);
  if (!bearer) return sendJson(res, 401, { error: "unauthorized", message: "missing API key" });
  const record = await resolveApiKey(ctx, bearer);
  if (!record) return sendJson(res, 401, { error: "unauthorized", message: "invalid API key" });
  const keyScope = record.scope;
  const scopeLabel =
    keyScope || (url.searchParams.get("scope") ?? "").trim() || (typeof body.scope === "string" ? body.scope : "") || "";
  const actor = ctx.capability?.actorId ?? ctx.actor?.p;
  const label: string = scopeLabel || (actor ? `personal:${actor}` : "llm:external");
  const started = Date.now();
  let upstream: Response;
  try {
    const target = `${endpoint.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const { scope: _scope, ...forward } = body as Record<string, unknown>;
    upstream = await fetch(target, {
      method: "POST",
      headers: { "content-type": "application/json", ...(endpoint.apiKey ? { authorization: `Bearer ${endpoint.apiKey}` } : {}) },
      body: JSON.stringify({ ...forward, stream: false }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (e) {
    return sendJson(res, 502, { error: "upstream_error", message: errMessage(e) });
  }
  const text = await upstream.text();
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    void 0;
  }
  const usageRaw = isObj(payload) && isObj((payload as { usage?: unknown }).usage) ? ((payload as { usage: unknown }).usage as Record<string, unknown>) : null;
  const inputTokens = typeof usageRaw?.prompt_tokens === "number" ? usageRaw.prompt_tokens : 0;
  const input = typeof usageRaw?.input_tokens === "number" ? usageRaw.input_tokens : inputTokens;
  const outputTokens = typeof usageRaw?.completion_tokens === "number" ? usageRaw.completion_tokens : 0;
  const output = typeof usageRaw?.output_tokens === "number" ? usageRaw.output_tokens : outputTokens;
  const usage: LlmCallUsage = {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    costUsd: (input / 1_000_000) * endpoint.input + (output / 1_000_000) * endpoint.output,
  };
  if (!(await underBudget(ctx, label, usage.costUsd))) {
    return sendJson(res, 429, { error: "budget_exceeded", message: `scope ${label} has exceeded its LLM budget` });
  }
  const model = typeof body.model === "string" ? body.model : "unknown";
  try {
    await ctx.deps.sessions?.recordLlmRequest(`llm-app:${label}`, {
      turnSeq: null,
      step: 0,
      model,
      scopeLabel: label as ScopeId,
      promptEnvelope: { model, messages: (body as { messages: unknown }).messages },
      usage,
      durationMs: Date.now() - started,
    });
  } catch (e) {
    console.warn("[llm-gateway] record failed:", errMessage(e));
  }
  if (!upstream.ok) {
    return sendJson(res, upstream.status === 429 ? 429 : 502, { error: "upstream", status: upstream.status, detail: payload ?? text.slice(0, 500) });
  }
  const final = isObj(payload) ? { ...payload, usage: { ...(usageRaw ?? {}), ...usage } } : payload;
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(final));
}

async function underBudget(ctx: ApiCtx, scope: string, costUsd: number): Promise<boolean> {
  const budget = await ctx.deps.llmBudgets?.get(scope);
  if (!budget || !budget.usdPerWindow) return true;
  const from = Date.now() - budget.windowMs;
  const rows = (await ctx.deps.sessions?.listLlmUsage({ scope, from })) ?? [];
  const spent = rows.reduce((sum, r) => sum + r.costUsd, 0);
  return spent + costUsd <= budget.usdPerWindow;
}

async function createApiKey(ctx: ApiCtx): Promise<void> {
  const { res } = ctx;
  const body = (ctx.body ?? {}) as Record<string, unknown>;
  const scope = typeof body?.scope === "string" ? body.scope.trim() : "";
  const label = typeof body?.label === "string" ? body.label.trim() : scope;
  const actor = ctx.capability?.actorId ?? ctx.actor?.p ?? "admin";
  if (!scope) return sendJson(res, 400, { error: "bad_request", message: "scope required" });
  const raw = `llm_${randomBytes(24).toString("base64url")}`;
  const id = keyHash(raw);
  const record: LlmApiKeyRecord = { scope, label, createdBy: actor, createdAt: Date.now(), revoked: false };
  await ctx.deps.llmApiKeys?.put(id, record);
  sendJson(res, 201, { key: raw, scope, label });
}

async function listApiKeys(ctx: ApiCtx): Promise<void> {
  const { res } = ctx;
  const records = (await ctx.deps.llmApiKeys?.entries()) ?? [];
  sendJson(res, 200, { keys: records.map(([id, r]) => ({ id: id.slice(0, 12), scope: r.scope, label: r.label, createdBy: r.createdBy, createdAt: r.createdAt, revoked: r.revoked })) });
}

async function revokeApiKey(ctx: ApiCtx): Promise<void> {
  const { res, params } = ctx;
  const id = params.id!;
  const record = await ctx.deps.llmApiKeys?.get(id);
  if (!record) return sendJson(res, 404, { error: "not_found" });
  await ctx.deps.llmApiKeys?.put(id, { ...record, revoked: true });
  sendJson(res, 200, { ok: true });
}

async function setBudget(ctx: ApiCtx): Promise<void> {
  const { res, params } = ctx;
  const body = (ctx.body ?? {}) as Record<string, unknown>;
  const scope = params.scope!;
  const usdPerWindow = typeof body?.usdPerWindow === "number" ? body.usdPerWindow : NaN;
  const windowMs = typeof body?.windowMs === "number" ? body.windowMs : 86_400_000;
  if (!Number.isFinite(usdPerWindow) || usdPerWindow < 0) return sendJson(res, 400, { error: "bad_request", message: "usdPerWindow required" });
  const record: LlmBudgetRecord = { usdPerWindow, windowMs };
  await ctx.deps.llmBudgets?.put(scope, record);
  sendJson(res, 200, { budget: { scope, ...record } });
}

async function listBudgets(ctx: ApiCtx): Promise<void> {
  const { res } = ctx;
  const records = (await ctx.deps.llmBudgets?.entries()) ?? [];
  sendJson(res, 200, { budgets: records.map(([scope, r]) => ({ scope, ...r })) });
}

function authBearer(req: { headers: Record<string, string | string[] | undefined> }): string | null {
  const raw = req.headers["authorization"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || !value.startsWith("Bearer ")) return null;
  return value.slice("Bearer ".length).trim() || null;
}

async function resolveApiKey(ctx: ApiCtx, raw: string): Promise<LlmApiKeyRecord | null> {
  const record = await ctx.deps.llmApiKeys?.get(keyHash(raw));
  if (!record || record.revoked) return null;
  return record;
}

function keyHash(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

async function listLlmUsage(ctx: ApiCtx): Promise<void> {
  const { res, url } = ctx;
  const scope = url.searchParams.get("scope")?.trim() || undefined;
  const from = url.searchParams.get("from") ? Number(url.searchParams.get("from")) : undefined;
  const to = url.searchParams.get("to") ? Number(url.searchParams.get("to")) : undefined;
  const rows = (await ctx.deps.sessions?.listLlmUsage({ scope, from, to })) ?? [];
  sendJson(res, 200, { usage: rows });
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export const llmRoutes: ReadonlyArray<Route<ApiCtx>> = [
  { method: "POST", path: "/v1/chat/completions", auth: "public", handle: chatCompletion },
  { method: "GET", path: "/v1/llm/usage", auth: "either", handle: listLlmUsage },
  { method: "POST", path: "/v1/llm/keys", auth: "either", handle: createApiKey },
  { method: "GET", path: "/v1/llm/keys", auth: "either", handle: listApiKeys },
  { method: "DELETE", path: "/v1/llm/keys/:id", auth: "either", handle: revokeApiKey },
  { method: "PUT", path: "/v1/llm/budgets/:scope", auth: "either", handle: setBudget },
  { method: "GET", path: "/v1/llm/budgets", auth: "either", handle: listBudgets },
];
