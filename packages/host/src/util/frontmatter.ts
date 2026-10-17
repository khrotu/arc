export interface FrontmatterBlock {
  found: boolean;
  front: string[];
  body: string;
}
export function splitFrontmatter(raw: string, terminators: string[] = ["---"]): FrontmatterBlock {
  const lines = raw.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return { found: false, front: [], body: raw };
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (terminators.includes(lines[i].trim())) { end = i; break; }
  }
  if (end === -1) return { found: false, front: [], body: raw };
  return { found: true, front: lines.slice(1, end), body: lines.slice(end + 1).join("\n").trim() };
}
export function parseFlatFrontmatter(lines: string[], stripQuotes = false): Record<string, string> {
  const data: Record<string, string> = {};
  for (const line of lines) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    if (!key) continue;
    let value = line.slice(idx + 1).trim();
    if (stripQuotes && value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) value = value.slice(1, -1).trim();
    data[key] = value;
  }
  return data;
}