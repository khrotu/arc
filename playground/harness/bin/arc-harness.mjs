#!/usr/bin/env node
import { main } from "../src/cli.mjs";

// Arc schedules housekeeping timers that keep the process alive; unref them once a command finishes.
const activeTimers = new Set();
const originalSetTimeout = globalThis.setTimeout;
const originalClearTimeout = globalThis.clearTimeout;
globalThis.setTimeout = function setTimeout(callback, delay, ...args) {
  if (typeof callback !== "function") return originalSetTimeout.call(this, callback, delay, ...args);
  let timer;
  const wrapped = function (...callArgs) {
    activeTimers.delete(timer);
    return callback.apply(this, callArgs);
  };
  timer = originalSetTimeout.call(this, wrapped, delay, ...args);
  activeTimers.add(timer);
  return timer;
};
globalThis.clearTimeout = function clearTimeout(timer) {
  activeTimers.delete(timer);
  return originalClearTimeout.call(this, timer);
};

await main(process.argv.slice(2));

for (const timer of activeTimers) {
  try {
    timer.unref?.();
  } catch {}
}
for (const handle of process._getActiveHandles?.() ?? []) {
  if (handle?.constructor?.name === "FSWatcher") {
    try {
      handle.close();
    } catch {}
  }
}
