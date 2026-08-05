export function localizeHtml(html: string, dict: Record<string, string>): string {
  let out = html;
  for (const [key, val] of Object.entries(dict)) {
    if (key.length < 3 || key === val) continue;
    const node = `>${key}<`;
    if (out.includes(node)) out = out.split(node).join(`>${val}<`);
    const quoted = `"${key}"`;
    if (out.includes(quoted)) out = out.split(quoted).join(`"${val}"`);
  }
  return out;
}
