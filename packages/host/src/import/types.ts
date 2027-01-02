import type { ProviderKind } from "../protocol/protocol.js";
export interface ImportCredential {
  key: string;
  agent: string;
  provider: string;
  label: string;
  kind: ProviderKind;
  baseUrl?: string;
  apiKey: string;
}
export interface ImportCredentialPreview {
  key: string;
  provider: string;
  label: string;
  baseUrl?: string;
  kind: ProviderKind;
  keyPreview: string;
}
export interface ImportMcpServer {
  name: string;
  transport: { type: "stdio"; command: string; args?: string[]; env?: Record<string, string>; cwd?: string } | { type: "http" | "sse"; url: string; headers?: Record<string, string> };
  enabled: boolean;
  source: string;
}
export interface ImportMcpPreview {
  name: string;
  transport: string;
  enabled: boolean;
}
export interface ImportSkill {
  name: string;
  description: string;
  content: string;
  source: string;
}
export interface ImportSkillPreview {
  name: string;
  description: string;
}
export interface ImportMemory {
  category: string;
  content: string;
  source: string;
}
export interface ImportMemoryPreview {
  category: string;
  preview: string;
}
export interface ImportRule {
  name: string;
  body: string;
  source: string;
}
export interface ImportRulePreview {
  name: string;
  preview: string;
}
export interface ImportMode {
  slug: string;
  name: string;
  roleDefinition: string;
  description: string;
  whenToUse: string;
  customInstructions?: string;
  groups: string[];
  source: string;
}
export interface ImportModePreview {
  slug: string;
  name: string;
}
export interface ImportPrompt {
  name: string;
  content: string;
  source: string;
}
export interface ImportPromptPreview {
  name: string;
  preview: string;
}
export interface ImportAgentSummary {
  agent: string;
  via: string;
  chats: number;
  messages: number;
  credentials: ImportCredential[];
  mcpServers: ImportMcpServer[];
  skills: ImportSkill[];
  memories: ImportMemory[];
  rules: ImportRule[];
  modes: ImportMode[];
  prompts: ImportPrompt[];
}
export interface ImportAgentSummaryPreview {
  agent: string;
  via: string;
  chats: number;
  messages: number;
  credentials: ImportCredentialPreview[];
  mcpServers: ImportMcpPreview[];
  skills: ImportSkillPreview[];
  memories: ImportMemoryPreview[];
  rules: ImportRulePreview[];
  modes: ImportModePreview[];
  prompts: ImportPromptPreview[];
}
export interface ImportedMessage {
  role: "user" | "assistant" | "tool";
  content: string;
  ts: number;
  thinking?: string;
  toolCalls?: { id: string; name: string; args: Record<string, unknown> }[];
  toolCallId?: string;
}
export interface ImportedStep {
  id: string;
  type: "thought" | "tool";
  title: string;
  ts: number;
  content?: string;
  output?: string;
  toolName?: string;
}
export interface ImportedChat {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ImportedMessage[];
  steps?: ImportedStep[];
}
export interface ImportChatsResult {
  chats: number;
  messages: number;
  bytes: number;
}
export interface ImportProviderRef { id: string; kind: string; baseUrl?: string; apiKey?: string; apiKeys?: string[] }
export type CredentialPlan = { action: "create" } | { action: "append"; id: string; index: number } | { action: "skip"; id: string };
export type PendingChat = { sessionId: string; title?: string; createdAt: number; updatedAt: number; messages: ImportedMessage[]; steps: ImportedStep[]; callsById: Map<string, { name: string; args: Record<string, unknown> }> };
export type ImportExtraKind = "mcp" | "skill" | "memory" | "rule" | "mode" | "prompt";