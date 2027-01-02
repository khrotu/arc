import type { DiffHunk, ProcessStep, TodoState } from "./process.js";
import type { ImportAgentSummaryPreview } from "../import/import.js";
export type Role = "system" | "user" | "assistant" | "tool" | "developer";
export type ModelTier = "low" | "medium" | "high" | "max";
export const MODEL_TIERS: readonly ModelTier[] = ["low", "medium", "high", "max"];
const LEGACY_MODEL_TIER_MAP: Record<string, ModelTier> = { free: "low", light: "medium", default: "high", heavy: "max" };
export function parseModelTier(value: unknown): ModelTier | undefined {
  if (typeof value !== "string") return;
  if ((MODEL_TIERS as readonly string[]).includes(value)) return value as ModelTier;
  return Object.prototype.hasOwnProperty.call(LEGACY_MODEL_TIER_MAP, value) ? LEGACY_MODEL_TIER_MAP[value] : undefined;
}
export function normalizeModelTier(value: unknown): ModelTier {
  return parseModelTier(value) ?? "high";
}
export interface ArcPrefs {
  backendDebugOverride?: boolean;
  backendDebugAgreedAt?: string;
}
export interface ModelDescriptor {
  id: string;
  label: string;
  tier: ModelTier;
  contextWindow: number;
  maxOutputTokens?: number;
  costPer1mIn: number;
  costPer1mOut: number;
  costPer1mCacheRead?: number;
  costPer1mCacheWrite?: number;
  providers: ProviderRef[];
}
export interface ProviderRef {
  id: string;
  kind: ProviderKind;
  remoteModel?: string;
  priority: number;
  weight?: number;
  costPer1mIn?: number;
  costPer1mOut?: number;
  costPer1mCacheRead?: number;
  costPer1mCacheWrite?: number;
  contextWindow?: number;
  maxOutputTokens?: number;
  imageInput?: boolean;
}
export interface CatalogProviderRef {
  providerId: string;
  slug: string;
}
export interface ModelCatalogEntry {
  key: string;
  label: string;
  contextLength?: number;
  maxOutputTokens?: number;
  priceIn?: number;
  priceOut?: number;
  priceCacheRead?: number;
  priceCacheWrite?: number;
  imageInput?: boolean;
  providers: CatalogProviderRef[];
  existingModelId?: string;
}
export type ProviderKind =
  | "302ai"
  | "abacus"
  | "abliteratedllm"
  | "abliteration-ai"
  | "above"
  | "adaption"
  | "adzuki"
  | "agentrouter"
  | "agnes"
  | "ai-router"
  | "ai21"
  | "aiand"
  | "aibadgr"
  | "aigrow"
  | "aihubmix"
  | "aiml-api"
  | "aimlapi"
  | "ainetcafe"
  | "aipg"
  | "aistupidlevel"
  | "aixy"
  | "aki-io"
  | "aleph-alpha"
  | "alibaba"
  | "alibaba-cn"
  | "alibaba-coding-plan"
  | "alibaba-coding-plan-cn"
  | "alibaba-token-plan"
  | "alibaba-token-plan-cn"
  | "amazon-bedrock"
  | "ambient"
  | "amd"
  | "amd-tokenlab"
  | "anonrouter"
  | "anthropic"
  | "any-llm"
  | "anyapi"
  | "anyscale"
  | "apexit"
  | "aphrodite"
  | "apiko"
  | "apiyi"
  | "arcee"
  | "atomic-chat"
  | "augure"
  | "auriko"
  | "autarcho"
  | "aws-bedrock"
  | "aws-bedrock-mantle"
  | "azure"
  | "azure-cognitive-services"
  | "azure-foundry"
  | "azure-openai"
  | "b-ai"
  | "baichuan"
  | "baidu-qianfan"
  | "baidu-qianfan-ai"
  | "bailing"
  | "baseten"
  | "bee"
  | "berget"
  | "bfl"
  | "bifrost"
  | "blueclaw"
  | "bothub"
  | "boundless"
  | "braintrust"
  | "bumo"
  | "butler"
  | "byteplus"
  | "bytez"
  | "cedarllm"
  | "cerebras"
  | "cheapaimodel"
  | "cheapest-token"
  | "cheapllm"
  | "chutes"
  | "clarifai"
  | "claudinio"
  | "cline-pass"
  | "cloudcode"
  | "cloudferro-sherlock"
  | "cloudflare-ai-gateway"
  | "cloudflare-workers-ai"
  | "cohere"
  | "comet-api"
  | "commandcode"
  | "compactifai"
  | "concentrate"
  | "confidential-ai"
  | "coralbricks"
  | "cortecs"
  | "crof"
  | "crossmodel"
  | "crusoe"
  | "daoxe"
  | "dashscope"
  | "databricks"
  | "datarobot"
  | "decart"
  | "decisionmodels"
  | "deepgram"
  | "deepinfra"
  | "deepseek"
  | "digitalocean"
  | "dinference"
  | "dothoosh"
  | "doubleword"
  | "drun"
  | "ebcloud"
  | "echo"
  | "edenai"
  | "elevenlabs"
  | "empiriolabs"
  | "engy"
  | "entrim"
  | "evroc"
  | "ezkielyna"
  | "fal"
  | "fastrouter"
  | "featherless"
  | "fiftyx"
  | "fireworks"
  | "fireworks-ai"
  | "fortytwo"
  | "freemodel"
  | "freetheai"
  | "frequency"
  | "friendli"
  | "frogbot"
  | "galadriel"
  | "gcp-vertex"
  | "gisoo"
  | "github-copilot"
  | "gitlab"
  | "gmi-cloud"
  | "gmicloud"
  | "gnani"
  | "google"
  | "google-vertex"
  | "google-vertex-anthropic"
  | "gpt4all"
  | "gpt4free"
  | "gradientai"
  | "graphn"
  | "greenpt"
  | "groq"
  | "helicone"
  | "heroku"
  | "hetzner"
  | "hopper"
  | "hostinger-router"
  | "hpc-ai"
  | "huawei-maas"
  | "hubris"
  | "huggingface"
  | "humain"
  | "hyper"
  | "hyperbolic"
  | "ibm-watsonx"
  | "iflowcn"
  | "impossibl"
  | "inception"
  | "inceptron"
  | "inco"
  | "infer"
  | "inferall"
  | "inference"
  | "inference-coop"
  | "inferenceapis"
  | "inferris"
  | "infersia"
  | "inferx"
  | "infomaniak"
  | "io-net"
  | "isoquant"
  | "iteracompute"
  | "jalapeno"
  | "jan"
  | "jiekou"
  | "jina"
  | "joingonka"
  | "jzstoken"
  | "keln"
  | "kenari"
  | "kilo"
  | "kilo-gateway"
  | "kimchi"
  | "kimi"
  | "kimi-cn"
  | "kimi-code-plan-cn"
  | "kimi-code-plan-global"
  | "kimi-for-coding"
  | "kitani"
  | "klavo"
  | "klokintegration"
  | "kluster-ai"
  | "koboldcpp"
  | "korouter"
  | "kosmik"
  | "kuae-cloud-coding-plan"
  | "kunavo"
  | "lambda-ai"
  | "laozhang"
  | "lemonade"
  | "lepton"
  | "lilac"
  | "liquid"
  | "litellm-proxy"
  | "lithosai"
  | "llama-api"
  | "llama-cpp"
  | "llamafile"
  | "llamagate"
  | "llmgateway"
  | "llmgateway-providers"
  | "llmhub"
  | "llmtech"
  | "llmtr"
  | "lm-studio"
  | "lmstudio"
  | "localai"
  | "logfare"
  | "logits"
  | "longcat"
  | "lowrouter"
  | "lucidquery"
  | "lucky-cat-api"
  | "lyceum"
  | "lynkr"
  | "mallard"
  | "manus"
  | "martian"
  | "meganova"
  | "melious"
  | "meragpt"
  | "merge-gateway"
  | "meta"
  | "minimax"
  | "minimax-cn"
  | "minimax-cn-coding-plan"
  | "minimax-coding-plan"
  | "mistral"
  | "mix-b-ai"
  | "mixlayer"
  | "moark"
  | "modal"
  | "model-oracle-ai"
  | "modelis"
  | "modelscope"
  | "modelslab"
  | "modular"
  | "moneo"
  | "moonshotai"
  | "moonshotai-cn"
  | "morph"
  | "munito"
  | "munito-eu"
  | "nan"
  | "nano-gpt"
  | "nanogpt"
  | "near-ai"
  | "nearai"
  | "nebius"
  | "nebula-b-ai"
  | "neon"
  | "neosmith"
  | "neuralwatt"
  | "new-api"
  | "nlp-cloud"
  | "nodecode"
  | "nokeep"
  | "nova"
  | "novita"
  | "novita-ai"
  | "nscale"
  | "nvidia"
  | "oathbreaker"
  | "obscurify"
  | "oci"
  | "ofox"
  | "ol-station-b-ai"
  | "ollama"
  | "ollama-cloud"
  | "one-api"
  | "openai"
  | "openai-compatible"
  | "opencode"
  | "opencode-go"
  | "openreason"
  | "openrouter"
  | "opper"
  | "oracle-oci"
  | "orcarouter"
  | "orq"
  | "outerlabs"
  | "ovhcloud"
  | "paraloncloud"
  | "pareto"
  | "pendra"
  | "perplexity"
  | "perplexity-agent"
  | "petals"
  | "phala"
  | "phase"
  | "pioneer"
  | "poe"
  | "pointy-arrow-api"
  | "poolside"
  | "portkey"
  | "powerspring"
  | "predibase"
  | "primalabs"
  | "prime"
  | "privatemode-ai"
  | "proxystacks"
  | "publicai"
  | "qihang-ai"
  | "qiniu-ai"
  | "qvac"
  | "radio-house-api"
  | "rayline"
  | "recraft"
  | "reflection"
  | "refuseless"
  | "regolo-ai"
  | "replicate"
  | "requesty"
  | "respan"
  | "routing-run"
  | "ruapi"
  | "runcrate"
  | "runinfra"
  | "runwayml"
  | "sagg"
  | "sakana"
  | "salad-cloud"
  | "sambanova"
  | "sandbase"
  | "sap-ai-core"
  | "sarvam"
  | "saygm"
  | "scaleway"
  | "scnet-token-plan"
  | "scx"
  | "scx-ai"
  | "sensenova"
  | "sglang"
  | "shareai"
  | "siliconflow"
  | "siliconflow-cn"
  | "snowflake-cortex"
  | "sokkan"
  | "sonar"
  | "sparrowcodes"
  | "spheron"
  | "stability-ai"
  | "stackit"
  | "standardcompute"
  | "steadyrouter"
  | "stepfun"
  | "stepfun-ai"
  | "stepfun-ai-step-plan"
  | "stepfun-step-plan"
  | "stepping-stone"
  | "subconscious"
  | "submodel"
  | "subq"
  | "superbot-gg"
  | "synthetic"
  | "synthorai"
  | "tabby"
  | "teamorouter"
  | "teapot-router"
  | "telnyx"
  | "tempr"
  | "tencent-cloud"
  | "tencent-coding-plan"
  | "tencent-token-plan"
  | "tencent-token-plan-intl"
  | "tencent-tokenhub"
  | "tensormesh"
  | "tensorx"
  | "tenstorrent"
  | "tgi"
  | "the-grid-ai"
  | "therouter"
  | "thinkingmachines"
  | "tinfoil"
  | "toapis"
  | "together"
  | "togetherai"
  | "tokengo"
  | "tokenharbor"
  | "tokenify"
  | "tokenlab"
  | "tokenrouter"
  | "tokenwatt"
  | "topaz"
  | "triton-inference"
  | "trustedrouter"
  | "trustedtokens"
  | "umans-ai"
  | "umans-ai-coding-plan"
  | "unbiased"
  | "uncensuredai"
  | "unify-ai"
  | "unorouter"
  | "unrestricted"
  | "uplinkswitch"
  | "upstage"
  | "v0"
  | "vancine"
  | "venice"
  | "vercel"
  | "verda"
  | "vispark"
  | "vivgrid"
  | "vllm"
  | "volcengine"
  | "volcengine-coding-plan"
  | "voyage"
  | "vscode-lm"
  | "vultr"
  | "wafer.ai"
  | "wallaby"
  | "wally"
  | "wandb"
  | "wandb-inference"
  | "watsonx"
  | "watt"
  | "wavespeed"
  | "writer"
  | "xai"
  | "xiaomi"
  | "xiaomi-mimo"
  | "xiaomi-token-plan-ams"
  | "xiaomi-token-plan-cn"
  | "xiaomi-token-plan-sgp"
  | "xinference"
  | "xpersona"
  | "xxapi"
  | "z-ai"
  | "z-ai-cn"
  | "zai"
  | "zai-coding-plan"
  | "zeldoc"
  | "zenifra"
  | "zenmux"
  | "zerogpu"
  | "zeroone"
  | "zhipuai"
  | "zhipuai-coding-plan"
  | "zro";
export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  label: string;
  baseUrl?: string;
  apiKey?: string;
  apiKeys?: string[];
  apiKeyCount?: number;
  startCommand?: string;
  enabled: boolean;
}
export type ProviderSummary = Omit<ProviderConfig, "apiKey" | "apiKeys"> & { hasApiKey: boolean; apiKeyCount: number; apiKeyPreviews?: string[] };
export interface ChatMessage {
  id: string;
  role: Role;
  content: string;
  thinking?: string;
  toolCallId?: string;
  toolCalls?: ToolCall[];
  ts: number;
  meta?: { modelId: string; providerId: string; tier: ModelTier };
  editedOriginal?: string;
  images?: { type: string; image_url: { url: string } }[];
  attachments?: { uri: string; preview?: string }[];
  noCompact?: boolean;
  hidden?: boolean;
}
export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}
export interface TurnUsage {
  prompt: number;
  completion: number;
  thinking: number;
  cost: number;
  cacheRead?: number;
  cacheWrite?: number;
  cacheReadCost?: number;
  costIn?: number;
  costOut?: number;
}
export interface TurnStatRecord {
  startTs: number;
  firstTokenTs?: number;
  endTs?: number;
  prompt: number;
  completion: number;
  thinking: number;
  cost: number;
  costIn?: number;
  costOut?: number;
}
export type ExecutionEvent =
  | { type: "tool_call"; turnId: string; toolCallId: string; toolName: string; args: Record<string, unknown>; ts: number; durationMs: number; ok: boolean; output?: string }
  | { type: "model_call"; turnId: string; modelId: string; providerId: string; tier: ModelTier; ts: number; durationMs: number; usage?: TurnUsage }
  | { type: "handoff"; turnId: string; fromModel: string; toModel: string; direction: "escalate" | "de-escalate"; reason: string; ts: number }
  | { type: "compaction"; turnId: string; before: number; after: number; reason: string; ts: number }
  | { type: "approval"; turnId: string; toolName: string; category: string; allowed: boolean; ts: number }
  | { type: "subagent_spawn"; turnId: string; name: string; tier: ModelTier; ts: number }
  | { type: "user_message"; turnId: string; content: string; ts: number }
  | { type: "checkpoint_snapshot"; turnId: string; fileCount: number; ts: number }
  | { type: "mode_switch"; turnId: string; from: string; to: string; ts: number }
  | { type: "context_compressed"; turnId: string; toolName: string; kind: string; saved: number; ts: number }
  | { type: "error"; turnId: string; message: string; ts: number }
  | { type: "retry"; turnId: string; toolName: string; attempt: number; reason: string; ts: number };
export type AutoApproveMode = "off" | "safe" | "allowlist" | "all";
export type ChatPrompt = { text: string; attachments?: { uri: string; preview?: string }[]; images?: string[]; modelId?: string; autoRouted?: boolean };
export type QueuedPrompt = ChatPrompt & { id: string; mode: "queued" | "now" };
export type ComposerDraft = {
  text: string;
  attachments: { uri: string; preview?: string }[];
  images: string[];
  pastes: { id: number; name: string; text: string; expanded: boolean }[];
};
export type ApprovalRequest = { type: "approval/request"; id: string; description: string; kind: "shell" | "destructive"; command?: string; silent?: boolean };
export type LiveChat = {
  preparing?: string;
  turnId?: string;
  partial?: { id: string; text: string; ts: number };
  todos?: { id: string; text: string; state: TodoState }[];
  question?: { id: string; question: string; options: string[] };
  approvals: ApprovalRequest[];
  queued?: QueuedPrompt;
  draft?: Partial<ComposerDraft>;
  stopped?: boolean;
  error?: { message: string; code?: string };
};
export type SettingsTarget = "models" | "providers";
export type HostMsg =
  | { type: "session/init"; sessionId: string; chatId?: string; models: ModelDescriptor[]; currentModelId: string; modes?: { slug: string; description: string }[]; currentMode?: string; reasoningEffort?: string }
  | { type: "session/message"; message: ChatMessage; sessionId?: string }
  | { type: "session/assistantText"; id: string; text: string; ts?: number; sessionId?: string }
  | { type: "session/steps"; steps: ProcessStep[]; sessionId?: string }
  | { type: "session/stepUpdate"; step: ProcessStep; sessionId?: string }
  | { type: "session/usage"; usage: TurnUsage; perModel: Record<string, TurnUsage> }
  | { type: "session/turnStats"; userMsgId: string; stats: TurnStatRecord; sessionId?: string }
  | { type: "session/turnStart"; turnId: string; sessionId?: string }
  | { type: "session/turnEnd"; turnId: string; ok: boolean; error?: string; stopped?: boolean; silent?: boolean; sessionId?: string }
  | { type: "session/queue"; queued?: QueuedPrompt }
  | { type: "session/preparing"; text?: string }
  | { type: "session/draft"; sessionId: string; patch: Partial<ComposerDraft> }
  | { type: "session/answered"; id: string }
  | { type: "mode/current"; mode: string }
  | { type: "session/clarification"; id: string; question: string; options: string[]; fromModel?: string }
  | { type: "session/handoff"; fromModel: string; toModel: string; reason: string }
  | { type: "todo/update"; items: { id: string; text: string; state: TodoState }[] }
  | { type: "session/attachment"; uri: string; preview: string }
  | { type: "chat/list"; chats: { id: string; title: string; updatedAt: number; cost: number; isActive: boolean }[] }
  | { type: "chat/current"; chatId: string }
  | { type: "context/stats"; usedPct: number; tokens: number; window: number; cost: number; inputTokens?: number; cacheRead?: number; cacheWrite?: number; cacheReadCost?: number; completionTokens?: number; costIn?: number; costOut?: number }
  | { type: "model/list"; models: ModelDescriptor[]; currentModelId: string }
  | { type: "provider/list"; providers: ProviderSummary[] }
  | { type: "config/get"; value: unknown; inReplyTo: string }
  | { type: "config/changed"; key: string; value: unknown }
  | { type: "mcp/list"; servers: { name: string; enabled: boolean; transport: "stdio" | "http" | "sse"; toolCount: number; status: string; oauth?: boolean }[] }
  | { type: "mcp/marketplaceResults"; results?: unknown[]; error?: string }
  | { type: "model/catalogResult"; entries: ModelCatalogEntry[]; reloadError?: string }
  | { type: "mode/list"; modes: { slug: string; roleDefinition: string; allowedTools: string[]; writeGlob?: string; description: string; whenToUse: string; model?: string; source: "builtin" | "workspace" | "global" }[] }
  | { type: "chat/searchResults"; results: { id: string; title: string; matches: string[] }[]; query?: string }
  | { type: "ui/showSettings"; tab?: SettingsTarget }
  | { type: "ui/showSearch" }
  | { type: "ui/showUpdate"; version: string; url: string }
  | ApprovalRequest
  | { type: "approval/resolved"; id: string }
  | { type: "autoApproveState"; active: boolean; mode?: AutoApproveMode }
  | { type: "search/indexProgress"; filesScanned: number; filesIndexed: number; chunksEmbedded: number; errors: number }
  | { type: "search/indexUpdated"; updated: string[]; removed: string[] }
  | { type: "mcp/testResult"; server?: string; output: string }
  | { type: "mcp/traffic"; line: string }
  | { type: "memory/list"; memories: { index: number; category: string; content: string; createdAt: string }[] }
  | { type: "hooks/list"; hooks: { event: string; command?: string; command_windows?: string; timeout_sec?: number; matchers?: { tool?: string; mode?: string; modelTier?: string } }[] }
  | { type: "session/replaceState"; messages: ChatMessage[]; steps: ProcessStep[]; loadComposer?: string; turnStats?: Record<string, TurnStatRecord>; sessionId?: string; live?: LiveChat }
  | { type: "error"; message: string; code?: "timeout" | "rate_limit" | "auth" | "provider" | "malformed" | "network" | "aborted"; inReplyTo?: string; silent?: boolean }
  | { type: "provider/serverState"; providerId: string; running: boolean; pid?: number; error?: string }
  | { type: "chat/polishResult"; original: string; polished: string }
  | { type: "chat/toolsSummary"; id: string; text: string }
  | { type: "chat/polishFailed"; original: string }
  | { type: "chat/routeResult"; original: string; modelId: string; modelLabel: string; aaScore: number; requiredScore: number; difficulty: number; domain?: string; confidence: number; tau?: number }
  | { type: "chat/routeFailed"; original: string; reason?: "no-model" | "model-unavailable" | "error" }
  | { type: "import/scanResult"; agents: ImportAgentSummaryPreview[] }
  | { type: "import/chatProgress"; agent: string; done: number; total: number }
  | { type: "import/chatDone"; agent: string; chats: number; messages: number; error?: string }
  | { type: "import/extrasDone"; agent: string; kind: string; count: number; error?: string }
  | { type: "router/decisionsModels"; models: { id: string; name: string }[]; error?: string }
  | { type: "suggestions/list"; items: { kind: string; id: string; label: string; detail?: string; tokens: number; idleMs?: number }[] }
  | { type: "prefs/state"; prefs: ArcPrefs }
  | { type: "data/deleteResult"; deleted: string[]; error?: string };
export type WebviewMsg =
  | ({ type: "chat/send"; chatId?: string } & ChatPrompt)
  | ({ type: "chat/queue"; chatId: string } & ChatPrompt)
  | { type: "chat/queueAction"; id: string; action: "edit" | "cancel" | "now"; text?: string }
  | { type: "chat/sync"; chatId: string }
  | { type: "chat/draft"; chatId: string; patch: Partial<ComposerDraft> }
  | { type: "chat/route"; text: string; attachments?: { uri: string; preview?: string }[]; images?: string[] }
  | { type: "chat/polish"; text: string }
  | { type: "chat/summarizeTools"; id: string; titles: string[] }
  | { type: "chat/saveGroupTitle"; stepId: string; title: string; mode: string }
  | { type: "chat/guidance"; text: string }
  | { type: "chat/stop" }
  | { type: "chat/retract"; turnId: string }
  | { type: "chat/continue" }
  | { type: "chat/answerClarification"; id: string; answer: string }
  | { type: "model/select"; modelId: string }
  | { type: "model/add"; model: ModelDescriptor }
  | { type: "model/remove"; modelId: string }
  | { type: "provider/add"; provider: Omit<ProviderConfig, "apiKey" | "apiKeys">; apiKey?: string; apiKeys?: string[] }
  | { type: "provider/update"; providerId: string; changes: { label?: string; baseUrl?: string; kind?: ProviderKind; startCommand?: string }; apiKey?: string; addApiKeys?: string[]; removeApiKeyIndices?: number[]; replaceApiKeys?: { index: number; key: string }[] }
  | { type: "provider/remove"; providerId: string }
  | { type: "provider/toggle"; providerId: string; enabled: boolean }
  | { type: "config/get"; key: string; id: string }
  | { type: "config/set"; key: string; value: unknown }
  | { type: "mcp/addServer"; name: string; transport: { type: "stdio"; command: string; args?: string[]; env?: Record<string, string> } | { type: "http" | "sse"; url: string; headers?: Record<string, string>; auth?: "oauth" } }
  | { type: "mcp/removeServer"; name: string }
  | { type: "mcp/toggleServer"; name: string; enabled: boolean }
  | { type: "mcp/list" }
  | { type: "mcp/marketplaceSearch"; query: string }
  | { type: "mcp/testCall"; server: string; tool: string }
  | { type: "mcp/authenticate"; server: string }
  | { type: "model/catalog"; query: string; reload?: boolean }
  | { type: "ui/attachSelection" }
  | { type: "ui/attachFile" }
  | { type: "ui/attachProblems" }
  | { type: "ui/attachAllProblems" }
  | { type: "ui/attachFileProblems" }
  | { type: "ui/attachCurrentFile" }
  | { type: "ui/attachGitDiff" }
  | { type: "ui/attachGitStaged" }
  | { type: "ui/attachChangedFiles" }
  | { type: "ui/attachPullRequest" }
  | { type: "ui/showProblems" }
  | { type: "ui/openFullscreen"; show?: "settings" | "search" }
  | { type: "ui/openExternal"; url: string }
  | { type: "ui/openSettings"; tab?: SettingsTarget }
  | { type: "ui/openFile"; path: string; line?: number; endLine?: number }
  | { type: "ui/openFileDiff"; path: string; hunks: DiffHunk[]; streamId?: string; afterHunks?: DiffHunk[] }
  | { type: "ui/openTurnDiff"; startTs: number; endTs: number }
  | { type: "ui/openPrompt" }
  | { type: "ui/newTask" }
  | { type: "attention/sound"; event: "done" | "approval" | "error" }
  | { type: "ready" }
  | { type: "chat/switch"; chatId: string }
  | { type: "chat/rename"; chatId: string; title: string }
  | { type: "chat/delete"; chatId: string }
  | { type: "chat/new" }
  | { type: "chat/compact" }
  | { type: "ui/openSidebar" }
  | { type: "search/reindex" }
  | { type: "model/bindUpdate"; modelId: string; providerId: string; remoteModel?: string; costPer1mIn?: number; costPer1mOut?: number; costPer1mCacheRead?: number; costPer1mCacheWrite?: number; contextWindow?: number; maxOutputTokens?: number; imageInput?: boolean }
  | { type: "mode/select"; mode: string }
  | { type: "mode/list" }
  | { type: "mode/save"; mode: { slug: string; roleDefinition: string; allowedTools: string[]; writeGlob?: string; description: string; whenToUse: string; model?: string }; scope?: "workspace" | "global" }
  | { type: "mode/delete"; slug: string; scope?: "workspace" | "global" }
  | { type: "autoApprove/set"; mode: AutoApproveMode }
  | { type: "approval/response"; id: string; allowed: boolean; rememberCommand?: string; rememberPrefix?: string }
  | { type: "approval/setPreset"; preset: string }
  | { type: "chat/search"; query: string }
  | { type: "chat/resume"; id: string }
  | { type: "chat/revertToMessage"; messageId: string; restoreFiles?: boolean; content?: string; loadToComposer?: boolean }
  | { type: "chat/fork"; messageId: string }
  | { type: "chat/editMessage"; messageId: string; newContent: string; content?: string }
  | { type: "memory/list" }
  | { type: "memory/delete"; index: number }
  | { type: "hooks/list" }
  | { type: "diff/accept"; filePath: string }
  | { type: "diff/reject"; filePath: string }
  | { type: "provider/list" }
  | { type: "provider/startServer"; providerId: string }
  | { type: "provider/stopServer"; providerId: string }
  | { type: "import/scan" }
  | { type: "import/credentials"; agent: string; keys: string[] }
  | { type: "import/chats"; agent: string }
  | { type: "import/extras"; agent: string; kind: "mcp" | "skill" | "memory" | "rule" | "mode" | "prompt"; keys: string[] }
  | { type: "router/decisionsRefresh" }
  | { type: "prefs/get" }
  | { type: "prefs/set"; prefs: ArcPrefs }
  | { type: "data/delete"; targets: { chats?: boolean; keys?: boolean; checkpoints?: boolean; agentState?: boolean } }
  | { type: "suggestions/list" }
  | { type: "suggestions/unload"; kind: string; id: string }
  | { type: "suggestions/dismiss"; kind: string; id: string };