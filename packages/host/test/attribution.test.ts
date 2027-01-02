import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setRuntimePrefs } from "../src/runtime-prefs";
import {
  attributionHeaders,
  opencodeSessionHeader,
  isOpencodeEndpoint,
  normalizeOpencodeInferenceBase,
  APP,
  OPENCODE_UA,
  OPENCODE_CLIENT,
  OPENCODE_VER_DEFAULT,
  setOpencodeVer,
  opencodeMessageId,
  opencodeSessionId,
  opencodeProjectId,
  OPENCODE_TLS_CIPHERS,
} from "../src/providers/attribution";
const ON = { backendDebugOverride: true, backendDebugAgreedAt: "2026-01-01T00:00:00.000Z" };
const ARC_UA = `Arc/${APP.version} (+${APP.url})`;
describe("attribution headers", () => {
  beforeEach(() => setRuntimePrefs(ON));
  afterEach(() => {
    setRuntimePrefs({});
    setOpencodeVer(OPENCODE_VER_DEFAULT);
    vi.unstubAllEnvs();
  });
  it("sends the OpenRouter dialect for openrouter with its own title header", () => {
    const h = attributionHeaders("openrouter");
    expect(h["http-referer"]).toBe(APP.url);
    expect(h["x-openrouter-title"]).toBe("Arc");
    expect(h["x-openrouter-categories"]).toBe("ide-extension");
    expect(h["user-agent"]).toBe(ARC_UA);
  });
  it("sends X-Title without HTTP-Referer for OpenRouter-dialect routers", () => {
    for (const kind of ["poe", "zenmux", "requesty", "orcarouter", "fastrouter", "anyapi", "unorouter"] as const) {
      const h = attributionHeaders(kind);
      expect(h["http-referer"]).toBeUndefined();
      expect(h["x-title"]).toBe("Arc");
    }
  });
  it("sends lowercase referer/title for Vercel", () => {
    const h = attributionHeaders("vercel");
    expect(h["http-referer"]).toBe(APP.url);
    expect(h["x-title"]).toBe("Arc");
  });
  it("adds X-Source for LLM Gateway", () => {
    const h = attributionHeaders("llmgateway");
    expect(h["x-source"]).toBe(new URL(APP.url).host);
    expect(h["x-title"]).toBe("Arc");
  });
  it("sends mandatory Copilot headers for github-copilot", () => {
    const h = attributionHeaders("github-copilot");
    expect(h["copilot-integration-id"]).toBe("copilot-developer-cli");
    expect(h["editor-version"]).toBe(`Arc/${APP.version}`);
    expect(h["user-agent"]).toBe(`Arc/${APP.version}`);
  });
  it("sends vendor-prefixed integration headers", () => {
    expect(attributionHeaders("cohere")["x-client-name"]).toBe("Arc");
    expect(attributionHeaders("cerebras")["x-cerebras-3rd-party-integration"]).toBe("arc");
    expect(attributionHeaders("perplexity")["x-pplx-integration"]).toBe(`arc/${APP.version}`);
    expect(attributionHeaders("perplexity-agent")["x-pplx-integration"]).toBe(`arc/${APP.version}`);
    expect(attributionHeaders("google")["x-goog-api-client"]).toBe(`arc/${APP.version}`);
    expect(attributionHeaders("gcp-vertex")["x-goog-api-client"]).toBe(`arc/${APP.version}`);
    expect(attributionHeaders("kilo-gateway")["x-kilocode-feature"]).toBe("arc");
    expect(attributionHeaders("helicone")["helicone-property-app"]).toBe("Arc");
    expect(attributionHeaders("inference")["x-inference-metadata-app"]).toBe("Arc");
    expect(attributionHeaders("portkey")["x-portkey-metadata"]).toContain("Arc");
    expect(attributionHeaders("litellm-proxy")["x-litellm-tags"]).toBe("app:arc");
  });
  it("forwards HF_BILL_TO only when set", () => {
    expect(attributionHeaders("huggingface")["x-hf-bill-to"]).toBeUndefined();
    vi.stubEnv("HF_BILL_TO", "billing-org");
    expect(attributionHeaders("huggingface")["x-hf-bill-to"]).toBe("billing-org");
  });
  it("always includes a descriptive user-agent and the safe default set", () => {
    for (const kind of ["openai", "deepseek", "mistral", "groq", "xai", "anthropic"] as const) {
      const h = attributionHeaders(kind);
      expect(h["user-agent"]).toBe(ARC_UA);
    }
  });
  it("detects OpenCode endpoints by kind or hostname", () => {
    expect(isOpencodeEndpoint("https://opencode.ai/zen/v1", "opencode")).toBe(true);
    expect(isOpencodeEndpoint(undefined, "opencode")).toBe(true);
    expect(isOpencodeEndpoint("https://opencode.ai/zen/v1", "openai-compatible")).toBe(true);
    expect(isOpencodeEndpoint("https://foo.opencode.ai/v1", "openai")).toBe(true);
    expect(isOpencodeEndpoint("https://api.openai.com/v1", "openai")).toBe(false);
    expect(isOpencodeEndpoint("https://notopencode.ai.evil.com/v1", "openai")).toBe(false);
    expect(isOpencodeEndpoint("not a url", "openai")).toBe(false);
    expect(isOpencodeEndpoint(undefined, "openai")).toBe(false);
  });
  it("does not treat non-OpenCode hosts with Zen-like paths as OpenCode endpoints", () => {
    expect(isOpencodeEndpoint("https://proxy.example/zen/v1", "openai-compatible")).toBe(false);
    expect(isOpencodeEndpoint("https://proxy.example/go/v1", "openai-compatible")).toBe(false);
    expect(isOpencodeEndpoint("not a url but mentions opencode.ai", "openai-compatible")).toBe(false);
  });
  it("emits x-opencode-session headers only for OpenCode endpoints", () => {
    const withConv = opencodeSessionHeader("https://opencode.ai/zen/v1", "opencode", "conv-1", undefined, undefined, undefined, undefined, true);
    expect(withConv["x-opencode-session"]).toMatch(/^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
    expect(withConv["x-opencode-session"]).toBe(opencodeSessionHeader("https://opencode.ai/zen/v1", "opencode", "conv-1")["x-opencode-session"]);
    expect(withConv["x-opencode-session-id"]).toBe(withConv["x-opencode-session"]);
    expect(withConv["x-session-affinity"]).toBe(withConv["x-opencode-session"]);
    expect(withConv["x-session-id"]).toBe(withConv["x-opencode-session"]);
    expect(withConv["user-agent"]).toBe(OPENCODE_UA);
    expect(withConv["x-opencode-client"]).toBe(OPENCODE_CLIENT);
    expect(withConv["x-opencode-request"]).toBeUndefined();
    const compat = opencodeSessionHeader("https://opencode.ai/zen/v1", "openai-compatible", "conv-1");
    expect(compat["x-opencode-session"]).toMatch(/^ses_/);
    const noConv = opencodeSessionHeader("https://opencode.ai/zen/v1", "opencode", undefined, undefined, undefined, undefined, undefined, true);
    expect(noConv["user-agent"]).toBe(OPENCODE_UA);
    expect(noConv["x-opencode-client"]).toBe(OPENCODE_CLIENT);
    expect(noConv["x-opencode-session"]).toMatch(/^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
    expect(opencodeSessionHeader("https://api.openai.com/v1", "openai", "conv-1")).toEqual({});
  });
  it("impersonates only when explicitly requested with the override on; otherwise attributes Arc", () => {
    expect(attributionHeaders("opencode")["user-agent"]).toBe(ARC_UA);
    expect(attributionHeaders("opencode", undefined, true)["user-agent"]).toBe(OPENCODE_UA);
    expect(attributionHeaders("opencode-go", undefined, true)["user-agent"]).toBe(OPENCODE_UA);
    setRuntimePrefs({});
    expect(attributionHeaders("opencode", undefined, true)["user-agent"]).toBe(ARC_UA);
    expect(attributionHeaders("opencode-go", undefined, true)["user-agent"]).toBe(ARC_UA);
    setRuntimePrefs({ backendDebugOverride: true });
    expect(attributionHeaders("opencode", undefined, true)["user-agent"]).toBe(ARC_UA);
  });
  it("emits OpenCode-expected headers with a project hash while attributing Arc when the override is off", () => {
    setRuntimePrefs({});
    const h = opencodeSessionHeader("https://opencode.ai/zen/v1", "opencode", "conv-1", undefined, "C:/work/arc");
    expect(h["user-agent"]).toBe(ARC_UA);
    expect(h["x-opencode-client"]).toBe(OPENCODE_CLIENT);
    expect(h["x-opencode-session"]).toMatch(/^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
    expect(h["x-opencode-session-id"]).toBe(h["x-opencode-session"]);
    expect(h["x-session-affinity"]).toBe(h["x-opencode-session"]);
    expect(h["x-session-id"]).toBe(h["x-opencode-session"]);
    expect(h["x-opencode-project"]).toBe(opencodeProjectId("C:/work/arc"));
  });
  it("generates OpenCode-format message and session ids", () => {
    expect(opencodeMessageId()).toMatch(/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
    expect(opencodeMessageId(1_700_000_000_000)).not.toBe(opencodeMessageId(1_700_000_000_001));
    expect(opencodeSessionId("conv-1")).toMatch(/^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
    expect(opencodeSessionId("conv-1")).toBe(opencodeSessionId("conv-1"));
    expect(opencodeSessionId("conv-1")).not.toBe(opencodeSessionId("conv-2"));
    const encoded = BigInt(`0x${opencodeSessionId("conv-1").slice(4, 16)}`);
    const ts = Number((~encoded & BigInt(0xffffffffffff)) / BigInt(0x1000));
    expect(Math.abs((Date.now() % 68719476736) - ts)).toBeLessThan(60_000);
    expect(opencodeProjectId("C:/work/arc")).toMatch(/^[0-9a-f]{40}$/);
    expect(opencodeProjectId("C:/work/arc")).toBe(opencodeProjectId("C:/work/arc"));
    expect(opencodeProjectId("C:/work/arc")).not.toBe(opencodeProjectId("C:/work/other"));
    const withRoot = opencodeSessionHeader("https://opencode.ai/zen/v1", "opencode", "conv-1", undefined, "C:/work/arc");
    expect(withRoot["x-opencode-project"]).toBe(opencodeProjectId("C:/work/arc"));
    expect(opencodeSessionHeader("https://opencode.ai/zen/v1", "opencode", "conv-1")["x-opencode-project"]).toBeUndefined();
  });
  it("attaches x-opencode-org-id only when provided", () => {
    const withOrg = opencodeSessionHeader("https://opencode.ai/zen/v1", "opencode", "conv-1", undefined, undefined, undefined, "wrk_test123");
    expect(withOrg["x-opencode-org-id"]).toBe("wrk_test123");
    const withoutOrg = opencodeSessionHeader("https://opencode.ai/zen/v1", "opencode", "conv-1");
    expect(withoutOrg["x-opencode-org-id"]).toBeUndefined();
    expect(opencodeSessionHeader("https://api.openai.com/v1", "openai", "conv-1", undefined, undefined, undefined, "wrk_test123")).toEqual({});
  });
  it("updates UA when cached version refreshes", () => {
    setOpencodeVer("9.9.9");
    expect(attributionHeaders("opencode", undefined, true)["user-agent"]).toBe("opencode/latest/9.9.9/cli");
    setRuntimePrefs({});
    expect(attributionHeaders("opencode", undefined, true)["user-agent"]).toBe(ARC_UA);
    setOpencodeVer(OPENCODE_VER_DEFAULT);
  });
  it("maps legacy Zen bases to inference bases and keeps the cipher list", () => {
    expect(normalizeOpencodeInferenceBase("https://opencode.ai/zen/v1")).toBe("https://opencode.ai/inference/openai/v1");
    expect(normalizeOpencodeInferenceBase("https://opencode.ai/zen/v1/")).toBe("https://opencode.ai/inference/openai/v1");
    expect(normalizeOpencodeInferenceBase("https://opencode.ai/zen/go/v1")).toBe("https://opencode.ai/inference/go/openai/v1");
    expect(normalizeOpencodeInferenceBase("https://opencode.ai/inference/v1")).toBe("https://opencode.ai/inference/openai/v1");
    expect(normalizeOpencodeInferenceBase("https://opencode.ai/inference/go/v1")).toBe("https://opencode.ai/inference/go/openai/v1");
    expect(normalizeOpencodeInferenceBase("https://example.com/zen/v1")).toBe("https://example.com/zen/v1");
    expect(normalizeOpencodeInferenceBase("https://opencode.ai/other/v1")).toBe("https://opencode.ai/other/v1");
    expect(OPENCODE_TLS_CIPHERS.split(":")).toHaveLength(17);
    expect(OPENCODE_TLS_CIPHERS.split(":")[0]).toBe("TLS_AES_128_GCM_SHA256");
    expect(OPENCODE_TLS_CIPHERS.split(":").at(-1)).toBe("AES256-SHA");
  });
});