export type LogLevel = "DEBUG" | "INFO" | "WARNING" | "ERROR" | "CRITICAL";
const ORDER: Record<LogLevel, number> = { DEBUG: 10, INFO: 20, WARNING: 30, ERROR: 40, CRITICAL: 50 };
let threshold: LogLevel = "DEBUG";
export function setLogLevel(level: LogLevel): void {
  threshold = level;
}
function enabled(level: LogLevel): boolean {
  return ORDER[level] >= ORDER[threshold];
}
export type LogHandler = (level: LogLevel, name: string, message: string) => void;
let handler: LogHandler = (level, name, message) => {
  const line = `${level} ${name} ${message}`;
  if (level === "ERROR" || level === "CRITICAL") console.error(line);
  else if (level === "WARNING") console.warn(line);
  else console.log(line);
};
export function setLogHandler(h: LogHandler): void {
  handler = h;
}
export function formatMessage(fmt: string, args: unknown[]): string {
  if (!args.length) return fmt;
  let i = 0;
  const body = String(fmt).replace(/%s/g, () => (i < args.length ? String(args[i++]) : "%s"));
  return i < args.length ? `${body} ${args.slice(i).map(String).join(" ")}` : body;
}
export interface Logger {
  debug(fmt: string, ...args: unknown[]): void;
  info(fmt: string, ...args: unknown[]): void;
  warning(fmt: string, ...args: unknown[]): void;
  error(fmt: string, ...args: unknown[]): void;
  critical(fmt: string, ...args: unknown[]): void;
  exception(fmt: string, ...args: unknown[]): void;
}
const warned = new Set<string>();
export function getLogger(name: string): Logger {
  const emit = (level: LogLevel, fmt: string, args: unknown[]): void => {
    if (enabled(level)) handler(level, name, formatMessage(fmt, args));
  };
  return {
    debug: (fmt, ...args) => emit("DEBUG", fmt, args),
    info: (fmt, ...args) => emit("INFO", fmt, args),
    warning: (fmt, ...args) => emit("WARNING", fmt, args),
    error: (fmt, ...args) => emit("ERROR", fmt, args),
    critical: (fmt, ...args) => emit("CRITICAL", fmt, args),
    exception: (fmt, ...args) => emit("ERROR", fmt, args),
  };
}
export function warnOnce(logger: Logger, key: string, fmt: string, ...args: unknown[]): void {
  if (warned.has(key)) return;
  warned.add(key);
  logger.warning(fmt, ...args);
}
export function errText(e: unknown): string {
  return (e as Error | undefined)?.message ?? String(e);
}
export function errStack(e: unknown): string {
  return (e as Error | undefined)?.stack ?? errText(e);
}
export interface HostLogger {
  info?: (message: string) => void;
  warn?: (message: string) => void;
  error?: (message: string) => void;
}
const BATCH_FLUSH_MS = 1000;
const BATCH_MAX_LINES = 500;
export function setBatchedHostLogger(logger: HostLogger, flushMs = BATCH_FLUSH_MS): () => void {
  const pending: Record<"info" | "warn" | "error", string[]> = { info: [], warn: [], error: [] };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const flush = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    const info = pending.info.length ? pending.info.join("\n") : "";
    const warn = pending.warn.length ? pending.warn.join("\n") : "";
    const error = pending.error.length ? pending.error.join("\n") : "";
    pending.info.length = 0;
    pending.warn.length = 0;
    pending.error.length = 0;
    if (info) logger.info?.(info);
    if (warn) logger.warn?.(warn);
    if (error) logger.error?.(error);
  };
  const push = (slot: "info" | "warn" | "error", message: string): void => {
    pending[slot].push(message);
    if (pending[slot].length >= BATCH_MAX_LINES) {
      flush();
      return;
    }
    if (!timer) {
      timer = setTimeout(flush, Math.max(50, flushMs));
      try {
        timer.unref?.();
      } catch { }
    }
  };
  setLogHandler((level, _name, message) => {
    if (disposed) return;
    if (level === "ERROR" || level === "CRITICAL") push("error", message);
    else if (level === "WARNING") push("warn", message);
    else push("info", message);
  });
  return () => {
    disposed = true;
    flush();
  };
}
export function setHostLogger(logger: HostLogger): void {
  setLogHandler((level, _name, message) => {
    if (level === "ERROR" || level === "CRITICAL") logger.error?.(message);
    else if (level === "WARNING") logger.warn?.(message);
    else logger.info?.(message);
  });
}
export function hostLog(message: string): void {
  getLogger("arc.host").info("%s", message);
}
export function hostWarn(message: string): void {
  getLogger("arc.host").warning("%s", message);
}
export function hostError(message: string): void {
  getLogger("arc.host").error("%s", message);
}
export const LOG: Logger = getLogger("arc.host");