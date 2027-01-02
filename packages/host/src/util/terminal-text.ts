const ANSI_RE = /[\u001b\u009b](?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[[()#;?]*[0-9;:.]*[0-9A-ORZcf-nqry=><~])/g;
export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}
export function collapseCarriageReturns(text: string): string {
  if (!text.includes("\r")) return text;
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      const parts = line.split("\r");
      for (let i = parts.length - 1; i >= 0; i--) if (parts[i] !== "") return parts[i];
      return "";
    })
    .join("\n");
}
export function normalizeTerminalOutput(text: string): string {
  return collapseCarriageReturns(stripAnsi(text));
}
export function clipHeadTail(text: string, limit: number, marker = "omitted"): string {
  if (text.length <= limit) return text;
  const headLen = Math.floor(limit / 3);
  const tailLen = limit - headLen;
  return `${text.slice(0, headLen)}\n...[${text.length - limit} chars ${marker}]...\n${text.slice(-tailLen)}`;
}