import type { ImportChatsResult, ImportedChat } from "./types.js";
import { homePaths } from "./paths.js";
import { chatEmitter, type ImportCounts } from "./messages.js";
import { importContinueChats } from "./continue.js";
import { importLegacyChats } from "./legacy-chats.js";
import { importSqliteChats } from "./sqlite-chats.js";
const KNOWN_AGENTS = new Set(["Cline", "Roo Code", "Zoo Code", "Kilo Code", "OpenCode", "ZCode", "Continue"]);
export async function importAgentChats(agent: string, home: string, sink: (chat: ImportedChat) => void, onProgress?: (done: number, total: number) => void): Promise<ImportChatsResult> {
  if (!KNOWN_AGENTS.has(agent)) throw new Error(`Unknown agent: ${agent}`);
  const p = homePaths(home);
  const counts: ImportCounts = { chats: 0, messages: 0, bytes: 0 };
  const emit = chatEmitter(agent, sink, counts);
  if (agent === "Continue") {
    importContinueChats(p, counts, emit, onProgress);
  } else if (agent === "Cline" || agent === "Roo Code" || agent === "Zoo Code" || agent === "Kilo Code") {
    importLegacyChats(p, agent, counts, emit, onProgress);
    if (agent === "Kilo Code") await importSqliteChats(p, agent, counts, emit, onProgress);
  } else {
    await importSqliteChats(p, agent, counts, emit, onProgress);
  }
  return counts;
}