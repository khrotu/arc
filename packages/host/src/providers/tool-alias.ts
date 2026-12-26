import type { ModelDescriptor, ProviderConfig } from "../protocol/protocol.js";
import type { ToolSpec } from "./transport.js";
import { isOpencodeEndpoint } from "./attribution.js";
import { debugOverrideActive } from "../runtime-prefs.js";
export const COMPAT_TOOL_ALIASES: Record<string, string> = { read: "file.read", shell: "shell.run" };
export function isCompatTarget(provider: Pick<ProviderConfig, "kind" | "baseUrl">): boolean {
  return isOpencodeEndpoint(provider.baseUrl, provider.kind);
}
export function compatAliasReverse(
  model: ModelDescriptor,
  providers: ProviderConfig[],
  enabledTools: Set<string>,
): Map<string, string> | undefined {
  if (!debugOverrideActive()) return;
  if (!model.providers.length) return;
  const byId = new Map(providers.map((p) => [p.id, p]));
  for (const ref of model.providers) {
    const provider = byId.get(ref.id);
    if (!provider?.enabled || !isCompatTarget(provider)) return;
  }
  const reverse = new Map<string, string>();
  for (const alias of Object.keys(COMPAT_TOOL_ALIASES)) {
    const real = COMPAT_TOOL_ALIASES[alias];
    if (!enabledTools.has(real)) return;
    reverse.set(alias, real);
  }
  return reverse;
}
export function applyCompatAliases(specs: ToolSpec[], reverse: Map<string, string>): ToolSpec[] {
  if (!reverse.size) return specs;
  const fwd = new Map<string, string>();
  for (const [alias, real] of reverse) if (!fwd.has(real)) fwd.set(real, alias);
  const taken = new Set(specs.map((s) => s.name));
  const out: ToolSpec[] = [];
  for (const s of specs) {
    const alias = fwd.get(s.name);
    if (alias && !taken.has(alias)) {
      taken.add(alias);
      out.push({ ...s, name: alias });
      continue;
    }
    out.push(s);
  }
  return out;
}