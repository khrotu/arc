import type { ProviderConfig } from "../protocol/protocol.js";
export type ApiStyle = "openai" | "anthropic";
export type OpenAiApiFormat = "chat" | "responses";
const ENDPOINT_MISSING_RE = /returned 40[45]\b|no such endpoint|unknown endpoint|unsupported endpoint|invalid url|invalid path|cannot (?:post|resolve)/i;
const CHAT_REJECTED_RE = /does not support (?:the )?chat|chat.?completions (?:is )?not support|only supports? (?:the )?responses/i;
const RESPONSES_REJECTED_RE = /does not support (?:the )?responses|responses(?: api)? (?:is )?not support|only supports? (?:the )?chat/i;
const ANTHROPIC_REJECTED_RE = /does not support (?:the )?(?:anthropic|messages)|messages(?: api)? (?:is )?not support|only supports? (?:the )?(?:openai|chat|responses)/i;
const PROTOCOL_REJECTED_RE = /modelprotocolunsupported|does not support this protocol|unsupported protocol|protocol (?:is )?not supported/i;
const PERSISTENT_5XX_RE = /returned 5\d\d:/;
function commonMismatch(errorMessage: string): boolean {
  if (PERSISTENT_5XX_RE.test(errorMessage)) return true;
  if (ENDPOINT_MISSING_RE.test(errorMessage)) return true;
  return PROTOCOL_REJECTED_RE.test(errorMessage);
}
export function isFormatMismatch(errorMessage: string, fmt: OpenAiApiFormat | "anthropic"): boolean {
  if (commonMismatch(errorMessage)) return true;
  if (fmt === "chat") return CHAT_REJECTED_RE.test(errorMessage);
  if (fmt === "responses") return RESPONSES_REJECTED_RE.test(errorMessage);
  return ANTHROPIC_REJECTED_RE.test(errorMessage);
}
export function isApiStyleMismatch(errorMessage: string, style: ApiStyle): boolean {
  if (commonMismatch(errorMessage)) return true;
  return style === "anthropic" ? ANTHROPIC_REJECTED_RE.test(errorMessage) : CHAT_REJECTED_RE.test(errorMessage) || RESPONSES_REJECTED_RE.test(errorMessage);
}
export function isAnthropicStyleUrl(baseUrl: string): boolean {
  if (!baseUrl) return false;
  const lower = baseUrl.toLowerCase();
  if (/\/messages\/?$/.test(lower)) return true;
  try {
    const url = new URL(lower);
    if (url.hostname === "api.anthropic.com" || url.hostname.endsWith(".anthropic.com")) return true;
    return /(?:^|\/)anthropic(?:\/|$)/.test(url.pathname);
  } catch {
    return /(?:^|\/)anthropic(?:\/|$)/.test(lower);
  }
}
export function detectApiStyle(provider: Pick<ProviderConfig, "kind" | "baseUrl">, baseUrl?: string): ApiStyle {
  const kind = String(provider.kind ?? "").toLowerCase();
  if (kind === "anthropic" || kind.includes("anthropic")) return "anthropic";
  return isAnthropicStyleUrl(baseUrl ?? provider.baseUrl ?? "") ? "anthropic" : "openai";
}
export function stripApiEndpoint(baseUrl: string): string {
  return (baseUrl || "").replace(/\/+$/, "").replace(/\/(?:chat\/completions|responses|messages)$/i, "");
}
export function openAiEndpointUrl(baseUrl: string, format: OpenAiApiFormat): string {
  const base = stripApiEndpoint(baseUrl);
  return `${base}/${format === "chat" ? "chat/completions" : "responses"}`;
}
export function anthropicMessagesUrl(baseUrl: string): string {
  const base = stripApiEndpoint(baseUrl);
  return /\/v1$/.test(base) ? `${base}/messages` : `${base}/v1/messages`;
}
export function anthropicModelsUrl(baseUrl: string): string {
  const base = stripApiEndpoint(baseUrl);
  return /\/v1$/.test(base) ? `${base}/models` : `${base}/v1/models`;
}