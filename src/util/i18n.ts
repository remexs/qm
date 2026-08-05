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

export function localeFromEnv(env: Record<string, string | undefined>): string {
  const raw = (env.QM_LOCALE ?? env.CORE_LOCALE ?? "en").toLowerCase();
  if (raw.startsWith("zh")) return "zh-CN";
  if (raw.startsWith("en")) return "en";
  return raw;
}
