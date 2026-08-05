export function localizeHtml(html: string, dict: Record<string, string>): string {
  let out = html;
  for (const [key, val] of Object.entries(dict)) {
    if (key.length < 3 || key === val) continue;
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`>${escaped}(?=[\\s<&/])`, "g"), `>${val}`);
    const quoted = `"${key}"`;
    if (out.includes(quoted)) out = out.split(quoted).join(`"${val}"`);
  }
  return out;
}
