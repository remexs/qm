export type I18nParams = Record<string, string | number>;

const dictionaries = new Map<string, Record<string, string>>();
let activeLocale = "en";

export function registerLocale(locale: string, dict: Record<string, string>): void {
  dictionaries.set(locale, dict);
}

export function setLocale(locale: string): void {
  if (locale) activeLocale = locale;
}

export function currentLocale(): string {
  return activeLocale;
}

export function t(template: string, params?: I18nParams): string {
  const dict = dictionaries.get(activeLocale);
  let out = dict?.[template] ?? template;
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      out = out.split(`{${key}}`).join(String(value));
    }
  }
  return out;
}

export function pickLocale(candidates: readonly (string | undefined | null)[], fallback = "en"): string {
  for (const c of candidates) {
    if (!c) continue;
    const norm = c.toLowerCase();
    if (norm.startsWith("zh")) return "zh-CN";
    if (norm.startsWith("en")) return "en";
    if (dictionaries.has(norm)) return norm;
  }
  return fallback;
}
