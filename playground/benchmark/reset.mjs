#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const PLAYGROUND_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");
const TARGETS = ["submissions", "results"];
const PRESERVE = new Set([".gitkeep"]);

function resetDirectory(name) {
  const target = path.resolve(PLAYGROUND_ROOT, name);
  const summary = { name, removed: 0, kept: 0, errors: [] };

  if (path.dirname(target) !== PLAYGROUND_ROOT) {
    summary.errors.push({ entry: ".", message: "refusing to reset a path outside the playground root" });
    return summary;
  }

  try {
    fs.mkdirSync(target, { recursive: true });
    const targetStats = fs.lstatSync(target);
    if (!targetStats.isDirectory() || targetStats.isSymbolicLink()) {
      summary.errors.push({ entry: ".", message: "target is not a plain directory" });
      return summary;
    }

    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      if (PRESERVE.has(entry.name)) {
        summary.kept++;
        continue;
      }
      const entryPath = path.join(target, entry.name);
      try {
        const stats = fs.lstatSync(entryPath);
        if (stats.isSymbolicLink()) fs.unlinkSync(entryPath);
        else fs.rmSync(entryPath, { recursive: true, force: true });
        summary.removed++;
      } catch (error) {
        summary.errors.push({ entry: entry.name, message: error.message });
      }
    }
  } catch (error) {
    summary.errors.push({ entry: ".", message: error.message });
  }

  return summary;
}

const summaries = TARGETS.map(resetDirectory);

process.stdout.write("Reset\n");
for (const summary of summaries) {
  const noun = summary.removed === 1 ? "entry" : "entries";
  process.stdout.write(`  ${summary.name}/: removed ${summary.removed} ${noun}; kept ${summary.kept} .gitkeep; directory ready\n`);
  for (const failure of summary.errors) {
    process.stderr.write(`  failed to reset ${summary.name}/${failure.entry}: ${failure.message}\n`);
  }
}
if (summaries.some((summary) => summary.errors.length > 0)) {
  process.exitCode = 1;
}
