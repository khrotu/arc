import type { WebviewMsg } from "@arc/host";
import { roughMessageSize } from "./ext-utils.js";
export const WEBVIEW_MESSAGE_KEYS: Record<string, readonly string[]> = {
  "chat/send": ["type", "chatId", "text", "attachments", "images", "modelId", "autoRouted"], "chat/polish": ["type", "text"], "chat/summarizeTools": ["type", "id", "titles"], "chat/saveGroupTitle": ["type", "stepId", "title", "mode"], "chat/route": ["type", "text", "attachments", "images"], "chat/guidance": ["type", "text"], "chat/stop": ["type"],
  "chat/queue": ["type", "chatId", "text", "attachments", "images", "modelId", "autoRouted"],
  "chat/queueAction": ["type", "id", "action", "text"], "chat/sync": ["type", "chatId"],
  "chat/draft": ["type", "chatId", "patch"],
  "chat/retract": ["type", "turnId"], "chat/continue": ["type"], "chat/answerClarification": ["type", "id", "answer"],
  "model/select": ["type", "modelId"], "model/add": ["type", "model"], "model/remove": ["type", "modelId"],
  "provider/add": ["type", "provider", "apiKey", "apiKeys"], "provider/update": ["type", "providerId", "changes", "apiKey", "addApiKeys", "removeApiKeyIndices", "replaceApiKeys"],
  "provider/remove": ["type", "providerId"], "provider/toggle": ["type", "providerId", "enabled"],
  "config/get": ["type", "key", "id"], "config/set": ["type", "key", "value"],
  "mcp/addServer": ["type", "name", "transport"], "mcp/removeServer": ["type", "name"], "mcp/toggleServer": ["type", "name", "enabled"],
  "mcp/list": ["type"], "mcp/marketplaceSearch": ["type", "query"], "mcp/testCall": ["type", "server", "tool"], "mcp/authenticate": ["type", "server"],
  "model/catalog": ["type", "query", "reload"],
  "ui/attachSelection": ["type"], "ui/attachFile": ["type"], "ui/attachProblems": ["type"], "ui/attachAllProblems": ["type"],
  "ui/attachFileProblems": ["type"], "ui/attachCurrentFile": ["type"], "ui/attachGitDiff": ["type"],
  "ui/attachGitStaged": ["type"], "ui/attachChangedFiles": ["type"], "ui/attachPullRequest": ["type"],
  "ui/showProblems": ["type"], "ui/openFullscreen": ["type", "show"], "ui/openSettings": ["type", "tab"], "ui/openFile": ["type", "path", "line", "endLine"],
  "ui/openFileDiff": ["type", "path", "hunks", "streamId", "afterHunks"], "ui/openTurnDiff": ["type", "startTs", "endTs"], "ui/openPrompt": ["type"], "ui/newTask": ["type"], "ready": ["type"],
  "chat/switch": ["type", "chatId"], "chat/rename": ["type", "chatId", "title"], "chat/delete": ["type", "chatId"],
  "chat/new": ["type"], "chat/compact": ["type"], "ui/openSidebar": ["type"],
  "ui/openExternal": ["type", "url"], "model/bindUpdate": ["type", "modelId", "providerId", "remoteModel", "costPer1mIn", "costPer1mOut", "costPer1mCacheRead", "costPer1mCacheWrite", "contextWindow", "maxOutputTokens", "imageInput"],
  "mode/select": ["type", "mode"], "mode/list": ["type"], "mode/save": ["type", "mode", "scope"], "mode/delete": ["type", "slug", "scope"],
  "autoApprove/set": ["type", "mode"], "approval/response": ["type", "id", "allowed", "rememberCommand", "rememberPrefix"],
  "approval/setPreset": ["type", "preset"], "chat/search": ["type", "query"], "chat/resume": ["type", "id"],
  "chat/revertToMessage": ["type", "messageId", "restoreFiles", "content", "loadToComposer"], "chat/fork": ["type", "messageId"],
  "chat/editMessage": ["type", "messageId", "newContent", "content"], "memory/list": ["type"], "memory/delete": ["type", "index"],
  "hooks/list": ["type"], "diff/accept": ["type", "filePath"], "diff/reject": ["type", "filePath"],
  "provider/list": ["type"], "provider/startServer": ["type", "providerId"], "provider/stopServer": ["type", "providerId"],
  "import/scan": ["type"], "import/credentials": ["type", "agent", "keys"], "import/chats": ["type", "agent"], "import/extras": ["type", "agent", "kind", "keys"], "router/decisionsRefresh": ["type"],
  "prefs/get": ["type"], "prefs/set": ["type", "prefs"], "data/delete": ["type", "targets"],
  "suggestions/list": ["type"], "suggestions/unload": ["type", "kind", "id"], "suggestions/dismiss": ["type", "kind", "id"],
  "attention/sound": ["type", "event"],
};
export function isWebviewMessage(raw: unknown): raw is WebviewMsg {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const value = raw as Record<string, unknown>;
  const type = value.type;
  if (typeof type !== "string" || !WEBVIEW_MESSAGE_KEYS[type]) return false;
  if (Object.keys(value).some((key) => !WEBVIEW_MESSAGE_KEYS[type].includes(key))) return false;
  if (roughMessageSize(value) > 2 * 1024 * 1024) return false;
  if (type === "ui/openSettings" && value.tab !== undefined && value.tab !== "models" && value.tab !== "providers") return false;
  if (type === "ui/openFullscreen" && value.show !== undefined && value.show !== "settings" && value.show !== "search") return false;
  if ((type === "config/get" || type === "config/set") && typeof value.key !== "string") return false;
  if ((type === "chat/sync" || type === "chat/queue" || (type === "chat/send" && value.chatId !== undefined)) && typeof value.chatId !== "string") return false;
  if (type === "chat/queueAction") {
    if (typeof value.id !== "string" || typeof value.action !== "string" || !["edit", "cancel", "now"].includes(value.action)) return false;
    if (value.action === "edit" && (typeof value.text !== "string" || !value.text.trim() || value.text.length > 500_000)) return false;
  }
  if (type === "chat/draft") {
    if (typeof value.chatId !== "string" || !value.patch || typeof value.patch !== "object" || Array.isArray(value.patch)) return false;
    const p = value.patch as Record<string, unknown>;
    if (Object.keys(p).some((k) => !["text", "attachments", "images", "pastes"].includes(k))) return false;
    if (p.text !== undefined && (typeof p.text !== "string" || p.text.length > 500_000)) return false;
    if (p.images !== undefined && (!Array.isArray(p.images) || p.images.length > 10 || !p.images.every((url) => typeof url === "string" && url.startsWith("data:image/")))) return false;
    if (p.attachments !== undefined && (!Array.isArray(p.attachments) || p.attachments.length > 20 || !p.attachments.every((a) => typeof a?.uri === "string" && (a.preview === undefined || typeof a.preview === "string")))) return false;
    if (p.pastes !== undefined && (!Array.isArray(p.pastes) || !p.pastes.every((a) => Number.isSafeInteger(a?.id) && typeof a.name === "string" && typeof a.text === "string" && typeof a.expanded === "boolean"))) return false;
  }
  if (type === "chat/send" || type === "chat/queue") {
    if (typeof value.text !== "string" || value.text.length > 500_000) return false;
    if (value.autoRouted !== undefined && typeof value.autoRouted !== "boolean") return false;
    if (value.images !== undefined && (!Array.isArray(value.images) || value.images.length > 10)) return false;
    if (value.attachments !== undefined && (!Array.isArray(value.attachments) || value.attachments.length > 20)) return false;
  }
  if (type === "approval/response" && (typeof value.id !== "string" || typeof value.allowed !== "boolean")) return false;
  if (type === "mcp/addServer") {
    const transport = value.transport as Record<string, unknown> | undefined;
    if (!transport || (transport.type !== "stdio" && transport.type !== "http" && transport.type !== "sse")) return false;
  }
  return true;
}