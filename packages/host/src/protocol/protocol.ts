import type { DiffHunk, ProcessStep } from "./process.js";
import type { ImportAgentSummaryPreview } from "../import/import.js";
export type Role = "system" | "user" | "assistant" | "tool" | "developer";
export type ModelTier = "free" | "light" | "default" | "heavy";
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
  | "abliteration-ai"
  | "above"
  | "agentrouter"
  | "agnes"
  | "ai-router"
  | "ai21"
  | "aiand"
  | "aibadgr"
  | "aihubmix"
  | "aiml-api"
  | "ainetcafe"
  | "aixy"
  | "aki-io"
  | "aleph-alpha"
  | "alibaba"
  | "alibaba-coding-plan"
  | "alibaba-coding-plan-cn"
  | "alibaba-token-plan"
  | "alibaba-token-plan-cn"
  | "ambient"
  | "amd"
  | "anthropic"
  | "any-llm"
  | "anyapi"
  | "anyscale"
  | "apexit"
  | "aphrodite"
  | "apiyi"
  | "arcee"
  | "atomic-chat"
  | "auriko"
  | "aws-bedrock"
  | "aws-bedrock-mantle"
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
  | "braintrust"
  | "byteplus"
  | "bytez"
  | "cerebras"
  | "chutes"
  | "clarifai"
  | "claudinio"
  | "cline-pass"
  | "cloudferro-sherlock"
  | "cloudflare-ai-gateway"
  | "cloudflare-workers-ai"
  | "cohere"
  | "comet-api"
  | "compactifai"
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
  | "deepgram"
  | "deepinfra"
  | "deepseek"
  | "digitalocean"
  | "dinference"
  | "drun"
  | "ebcloud"
  | "echo"
  | "edenai"
  | "elevenlabs"
  | "empiriolabs"
  | "engy"
  | "evroc"
  | "fal"
  | "fastrouter"
  | "featherless"
  | "fireworks"
  | "freemodel"
  | "freetheai"
  | "friendli"
  | "frogbot"
  | "galadriel"
  | "gcp-vertex"
  | "github-copilot"
  | "gitlab"
  | "gmi-cloud"
  | "google"
  | "gpt4all"
  | "gpt4free"
  | "gradientai"
  | "greenpt"
  | "groq"
  | "helicone"
  | "heroku"
  | "hetzner"
  | "hpc-ai"
  | "huggingface"
  | "hyper"
  | "hyperbolic"
  | "ibm-watsonx"
  | "iflowcn"
  | "impossibl"
  | "inception"
  | "inceptron"
  | "inco"
  | "infer"
  | "inference"
  | "inferx"
  | "infomaniak"
  | "io-net"
  | "iteracompute"
  | "jalapeno"
  | "jan"
  | "jiekou"
  | "jina"
  | "kenari"
  | "kilo-gateway"
  | "kimi"
  | "kimi-cn"
  | "kimi-code-plan-global"
  | "kimi-for-coding"
  | "klokintegration"
  | "kluster-ai"
  | "koboldcpp"
  | "kosmik"
  | "kuae-cloud-coding-plan"
  | "lambda-ai"
  | "laozhang"
  | "lemonade"
  | "lepton"
  | "lilac"
  | "litellm-proxy"
  | "llama-api"
  | "llama-cpp"
  | "llamafile"
  | "llamagate"
  | "llmgateway"
  | "llmhub"
  | "llmtech"
  | "llmtr"
  | "lm-studio"
  | "localai"
  | "logfare"
  | "longcat"
  | "lowrouter"
  | "lucidquery"
  | "lucky-cat-api"
  | "lynkr"
  | "manus"
  | "martian"
  | "meganova"
  | "melious"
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
  | "morph"
  | "nan"
  | "nanogpt"
  | "near-ai"
  | "nebius"
  | "nebula-b-ai"
  | "neon"
  | "neosmith"
  | "neuralwatt"
  | "new-api"
  | "nlp-cloud"
  | "nova"
  | "novita"
  | "nscale"
  | "nvidia"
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
  | "ovhcloud"
  | "pareto"
  | "pendra"
  | "perplexity"
  | "perplexity-agent"
  | "petals"
  | "pioneer"
  | "poe"
  | "pointy-arrow-api"
  | "poolside"
  | "portkey"
  | "predibase"
  | "privatemode-ai"
  | "publicai"
  | "qihang-ai"
  | "qiniu-ai"
  | "qvac"
  | "radio-house-api"
  | "recraft"
  | "regolo-ai"
  | "replicate"
  | "requesty"
  | "routing-run"
  | "runinfra"
  | "runwayml"
  | "sakana"
  | "salad-cloud"
  | "sambanova"
  | "sap-ai-core"
  | "sarvam"
  | "scaleway"
  | "scnet-token-plan"
  | "scx"
  | "sensenova"
  | "sglang"
  | "shareai"
  | "siliconflow"
  | "siliconflow-cn"
  | "snowflake-cortex"
  | "sonar"
  | "spheron"
  | "stability-ai"
  | "stackit"
  | "standardcompute"
  | "stepfun"
  | "stepfun-ai"
  | "stepfun-ai-step-plan"
  | "stepfun-step-plan"
  | "subconscious"
  | "submodel"
  | "synthetic"
  | "tabby"
  | "telnyx"
  | "tempr"
  | "tencent-cloud"
  | "tencent-coding-plan"
  | "tencent-token-plan"
  | "tencent-tokenhub"
  | "tensormesh"
  | "tensorx"
  | "tgi"
  | "the-grid-ai"
  | "thinkingmachines"
  | "tinfoil"
  | "together"
  | "tokengo"
  | "tokenrouter"
  | "topaz"
  | "triton-inference"
  | "trustedrouter"
  | "umans-ai"
  | "umans-ai-coding-plan"
  | "unify-ai"
  | "unorouter"
  | "upstage"
  | "v0"
  | "vancine"
  | "venice"
  | "vercel"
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
  | "wandb"
  | "wandb-inference"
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
  | "z-ai"
  | "z-ai-cn"
  | "zai-coding-plan"
  | "zeldoc"
  | "zenifra"
  | "zenmux"
  | "zeroone"
  | "zhipuai-coding-plan";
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
export type HostMsg =
  | { type: "session/init"; sessionId: string; chatId?: string; models: ModelDescriptor[]; currentModelId: string; modes?: { slug: string; description: string }[]; currentMode?: string }
  | { type: "session/message"; message: ChatMessage; sessionId?: string }
  | { type: "session/assistantText"; id: string; text: string; sessionId?: string }
  | { type: "session/steps"; steps: ProcessStep[]; sessionId?: string }
  | { type: "session/stepUpdate"; step: ProcessStep; sessionId?: string }
  | { type: "session/usage"; usage: TurnUsage; perModel: Record<string, TurnUsage> }
  | { type: "session/turnStart"; turnId: string; sessionId?: string }
  | { type: "session/turnEnd"; turnId: string; ok: boolean; error?: string; sessionId?: string }
  | { type: "session/done" }
  | { type: "session/clarification"; id: string; question: string; options: string[]; fromModel?: string }
  | { type: "session/handoff"; fromModel: string; toModel: string; reason: string }
  | { type: "todo/update"; items: { id: string; text: string; state: "pending" | "in_progress" | "done" }[] }
  | { type: "session/compaction"; before: number; after: number; reason: string }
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
  | { type: "ui/showSettings" }
  | { type: "ui/showSearch" }
  | { type: "ui/showUpdate"; version: string; url: string }
  | { type: "approval/request"; id: string; description: string; kind: "shell" | "destructive"; command?: string }
  | { type: "autoApproveState"; active: boolean; mode?: AutoApproveMode }
  | { type: "search/indexProgress"; filesScanned: number; filesIndexed: number; chunksEmbedded: number; errors: number }
  | { type: "search/indexUpdated"; updated: string[]; removed: string[] }
  | { type: "mcp/testResult"; server?: string; output: string }
  | { type: "mcp/traffic"; line: string }
  | { type: "memory/list"; memories: { index: number; category: string; content: string; createdAt: string }[] }
  | { type: "hooks/list"; hooks: { event: string; command?: string; command_windows?: string; timeout_sec?: number; matchers?: { tool?: string; mode?: string; modelTier?: string } }[] }
  | { type: "session/replaceState"; messages: ChatMessage[]; steps: ProcessStep[]; loadComposer?: string }
  | { type: "session/guidance"; text: string }
  | { type: "error"; message: string; code?: "timeout" | "rate_limit" | "auth" | "provider" | "malformed" | "network" | "aborted"; inReplyTo?: string }
  | { type: "provider/internalSetupProgress"; phase: string; pct: number; error?: string }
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
  | { type: "chat/send"; text: string; attachments?: { uri: string; preview?: string }[]; images?: string[]; modelId?: string; autoRouted?: boolean }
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
  | { type: "ui/openSettings" }
  | { type: "ui/openFile"; path: string; line?: number; endLine?: number }
  | { type: "ui/openFileDiff"; path: string; hunks: DiffHunk[]; streamId?: string }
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
  | { type: "chat/editMessage"; messageId: string; newContent: string; content?: string }
  | { type: "memory/list" }
  | { type: "memory/delete"; index: number }
  | { type: "hooks/list" }
  | { type: "diff/accept"; filePath: string }
  | { type: "diff/reject"; filePath: string }
  | { type: "provider/list" }
  | { type: "provider/setupInternal" }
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