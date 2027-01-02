import type { TodoState } from "../todo/state.js";
export type { TodoState } from "../todo/state.js";
export type StepType =
  | "tool_group"
  | "tool"
  | "subagent"
  | "handoff"
  | "todo_list"
  | "clarification"
  | "thought"
  | "result"
  | "error";
export interface TodoItem {
  id: string;
  text: string;
  state: TodoState;
}
export interface DiffHunk {
  added: boolean;
  removed: boolean;
  value: string;
  oldStart?: number;
  newStart?: number;
  count?: number;
}
export interface ProcessStep {
  id: string;
  type: StepType;
  title: string;
  ts?: number;
  durationMs?: number;
  pending?: boolean;
  content?: string;
  command?: string;
  output?: string;
  runAfterCommand?: string;
  runAfterOutput?: string;
  toolName?: string;
  filePath?: string;
  diffHunks?: DiffHunk[];
  fromModel?: string;
  toModel?: string;
  reason?: string;
  modelId?: string;
  modelLabel?: string;
  modelSlug?: string;
  todos?: TodoItem[];
  options?: string[];
  children?: ProcessStep[];
  interrupted?: boolean;
  groupTitle?: string;
  groupTitleMode?: string;
  review?: "accepted" | "rejected";
}