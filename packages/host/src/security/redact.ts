const SECRET_PATTERNS: [RegExp, string][] = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]"],
  [/\bsk-or-v1-[0-9a-fA-F]{64}\b/g, "[REDACTED]"],
  [/\bsk-kimi-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED]"],
  [/\bsk-ant-(?:api\d+-|admin\d+-)?[A-Za-z0-9_-]{20,}\b/g, "[REDACTED]"],
  [/\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b/g, "[REDACTED]"],
  [/\b(?:xai|pplx|tvly)-[A-Za-z0-9]{16,}\b/g, "[REDACTED]"],
  [/\b(?:gsk|hf|fw)_[A-Za-z0-9]{16,}\b/g, "[REDACTED]"],
  [/\bpio_sk_[A-Za-z0-9]{16,}\b/g, "[REDACTED]"],
  [/\br8_[A-Za-z0-9_-]{16,}\b/g, "[REDACTED]"],
  [/\bgh[opurs]_[A-Za-z0-9]{22,}\b/g, "[REDACTED]"],
  [/\bgithub_pat_[A-Za-z0-9_]{22,}\b/g, "[REDACTED]"],
  [/\bglpat-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED]"],
  [/\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g, "[REDACTED]"],
  [/\bxox[a-z]-[A-Za-z0-9-]{10,}\b/g, "[REDACTED]"],
  [/\bxapp-[A-Za-z0-9-]+(?:-[A-Za-z0-9-]+)+\b/g, "[REDACTED]"],
  [/\b(?:AKIA|ASIA|ABIA|ACCA|A3T)[0-9A-Z]{16}\b/g, "[REDACTED]"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, "[REDACTED]"],
  [/\bGOCSPX-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED]"],
  [/\b[0-9a-fA-F]{32}\.[A-Za-z0-9_-]{16,}\b/g, "[REDACTED]"],
  [/\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]"],
  [/\bnpm_[A-Za-z0-9]{20,}\b/g, "[REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[REDACTED]"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]{0,200}?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]"],
  [/\bx-api-key\s*[:=]\s*['"]?[A-Za-z0-9._~+/=-]{8,}['"]?/gi, "x-api-key=[REDACTED]"],
  [/\bapi[_-]?key\s*[:=]\s*['"]?[A-Za-z0-9._~+/=-]{8,}['"]?/gi, "api_key=[REDACTED]"],
];
export function redactSecrets(text: string, secrets: (string | undefined)[] = [], maxLength = 4096): string {
  let redacted = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 6) redacted = redacted.split(secret).join("[REDACTED]");
  }
  for (const [re, replacement] of SECRET_PATTERNS) redacted = redacted.replace(re, replacement);
  return maxLength >= 0 ? redacted.slice(0, maxLength) : redacted;
}