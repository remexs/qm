import { randomUUID } from "node:crypto";
import type { ApiCtx, Route } from "./route.ts";
import { sendJson } from "../http.ts";
import { errMessage } from "../../util/errors.ts";
import { resolveModel } from "../../model/pi-models.ts";
import type { LlmCallUsage } from "../../sessions/session-store.ts";
import type { ScopeId } from "../../types.ts";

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
    const key = await ctx.deps.modelCredentials?.resolve(runtime.provider as never);
    return { baseUrl: runtime.baseUrl, apiKey: key ?? null, input: m.cost.input, output: m.cost.output };
  }
  const builtin = resolveModel(modelId);
  if (!builtin) return null;
  const key = await ctx.deps.modelCredentials?.resolve(builtin.provider as never);
  return { baseUrl: builtin.baseUrl, apiKey: key ?? null, input: builtin.cost?.input ?? 0, output: builtin.cost?.output ?? 0 };
}

async function chatCompletion(ctx: ApiCtx): Promise<void> {
  const { res, body, url } = ctx;
  if (!isObj(body) || typeof body.model !== "string" || !Array.isArray(body.messages)) {
    return sendJson(res, 400, { error: "bad_request", message: "model and messages required" });
  }
  const endpoint = await resolveEndpoint(ctx, body.model);
  if (!endpoint || !endpoint.apiKey) {
    return sendJson(res, 400, { error: "unknown_model", message: `model ${body.model} is not configured` });
  }
  const scopeLabel =
    (url.searchParams.get("scope") ?? "").trim() || (isObj(body) && typeof body.scope === "string" ? body.scope : "") || "";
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
  const input = typeof usageRaw?.prompt_tokens === "number" ? usageRaw.prompt_tokens : typeof usageRaw?.input_tokens === "number" ? usageRaw.input_tokens : 0;
  const output = typeof usageRaw?.completion_tokens === "number" ? usageRaw.completion_tokens : typeof usageRaw?.output_tokens === "number" ? usageRaw.output_tokens : 0;
  const usage: LlmCallUsage = {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    costUsd: (input / 1_000_000) * endpoint.input + (output / 1_000_000) * endpoint.output,
  };
  const model = typeof body.model === "string" ? body.model : "unknown";
  try {
    await ctx.deps.sessions?.recordLlmRequest(`llm-app:${label}`, {
      turnSeq: null,
      step: 0,
      model,
      scopeLabel: label as ScopeId,
      request: { model, messages: (body as { messages: unknown }).messages },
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
  { method: "POST", path: "/v1/chat/completions", auth: "either", handle: chatCompletion },
  { method: "GET", path: "/v1/llm/usage", auth: "either", handle: listLlmUsage },
];
