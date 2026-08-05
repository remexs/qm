export interface CustomProviderConfig {
  id: string;
  name?: string;
  baseUrl: string;
  apiKeyEnv?: string;
  api?: string;
  models: readonly string[];
}

const DEFAULT_API = "openai-completions";

let current: readonly CustomProviderConfig[] = [];

export function setCustomProviders(providers: readonly CustomProviderConfig[]): void {
  current = providers;
}

export function customProviders(): readonly CustomProviderConfig[] {
  return current;
}

export function parseProvidersEnv(raw: string | undefined): CustomProviderConfig[] {
  if (!raw?.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const list = Array.isArray(parsed) ? parsed : Object.entries(parsed as Record<string, unknown>).map(([id, value]) =>
    typeof value === "object" && value !== null ? { id, ...(value as Record<string, unknown>) } : { id, baseUrl: String(value ?? "") },
  );
  const out: CustomProviderConfig[] = [];
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const { id, name, baseUrl, apiKeyEnv, api, models } = entry as Record<string, unknown>;
    if (typeof id !== "string" || !id || typeof baseUrl !== "string" || !baseUrl) continue;
    const modelList = Array.isArray(models) ? models.filter((m): m is string => typeof m === "string") : [];
    if (!modelList.length) continue;
    out.push({
      id,
      name: typeof name === "string" ? name : undefined,
      baseUrl,
      apiKeyEnv: typeof apiKeyEnv === "string" ? apiKeyEnv : undefined,
      api: typeof api === "string" ? api : DEFAULT_API,
      models: modelList,
    });
  }
  return out;
}

export function apiKeyFor(provider: CustomProviderConfig): string | undefined {
  return provider.apiKeyEnv ? process.env[provider.apiKeyEnv]?.trim() || undefined : undefined;
}

export function renderModelsJson(providers: readonly CustomProviderConfig[]): string {
  const record: Record<string, Record<string, unknown>> = {};
  for (const provider of providers) {
    record[provider.id] = {
      name: provider.name,
      baseUrl: provider.baseUrl,
      api: provider.api,
      models: provider.models.map((id) => ({ id })),
    };
  }
  return JSON.stringify({ providers: record });
}
