/* eslint-disable no-console */
import { AsyncLocalStorage } from "node:async_hooks";
import { redactSecrets } from "../security/redact.js";
export type LogLevel = "DEBUG" | "INFO" | "WARNING" | "ERROR" | "CRITICAL";
export type LogFormat = "text" | "json";
export type LogContext = Record<string, unknown>;
export interface LogError {
  name: string;
  message: string;
  stack?: string;
}
export interface LogRecord {
  time: string;
  pid: number;
  level: LogLevel;
  name: string;
  message: string;
  context?: LogContext;
  error?: LogError;
}
export type LogHandler = (record: LogRecord) => void;
const ORDER: Record<LogLevel, number> = { DEBUG: 10, INFO: 20, WARNING: 30, ERROR: 40, CRITICAL: 50 };
const LEVELS: LogLevel[] = ["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"];
const MAX_LOG_MESSAGE_CHARS = 16_384;
const MAX_LOG_STACK_CHARS = 32_768;
const MAX_CONTEXT_VALUE_CHARS = 1_024;
const SENSITIVE_CONTEXT_KEY = /^(?:api[_-]?key|authorization|token|password|secret|credential|headers?|cookies?)$/i;
let threshold: LogLevel = "INFO";
let format: LogFormat = "text";
const loggerLevels = new Map<string, LogLevel>();
const logContext = new AsyncLocalStorage<LogContext>();
export function parseLogLevel(value: unknown): LogLevel | undefined {
  if (typeof value !== "string") return;
  const upper = value.trim().toUpperCase();
  return (LEVELS as string[]).includes(upper) ? (upper as LogLevel) : undefined;
}
function normalizeFormat(value: unknown): LogFormat | undefined {
  if (typeof value !== "string") return;
  const lower = value.trim().toLowerCase();
  return lower === "text" || lower === "json" ? lower : undefined;
}
export function parseLoggerLevels(spec: string | undefined): Record<string, LogLevel> {
  const result: Record<string, LogLevel> = {};
  if (!spec) return result;
  for (const part of spec.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const level = parseLogLevel(part.slice(eq + 1));
    if (name && level) result[name] = level;
  }
  return result;
}
const envLevel = parseLogLevel(process.env.ARC_LOG_LEVEL);
if (envLevel) threshold = envLevel;
const envFormat = normalizeFormat(process.env.ARC_LOG_FORMAT);
if (envFormat) format = envFormat;
for (const [name, level] of Object.entries(parseLoggerLevels(process.env.ARC_LOG_LEVELS))) {
  loggerLevels.set(name, level);
}
export function setLogLevel(level: LogLevel | string): void {
  const parsed = parseLogLevel(level);
  if (parsed) threshold = parsed;
}
export function getLogLevel(): LogLevel {
  return threshold;
}
export function setLogFormat(next: LogFormat | string): void {
  const parsed = normalizeFormat(next);
  if (parsed) format = parsed;
}
export function getLogFormat(): LogFormat {
  return format;
}
export function setLoggerLevels(levels: Record<string, LogLevel | string>): void {
  loggerLevels.clear();
  for (const [name, level] of Object.entries(levels)) {
    const parsed = parseLogLevel(level);
    if (name && parsed) loggerLevels.set(name, parsed);
  }
}
export function setLoggerLevel(name: string, level: LogLevel | string): void {
  const parsed = parseLogLevel(level);
  if (name && parsed) loggerLevels.set(name, parsed);
}
export interface LoggingConfig {
  level?: LogLevel | string;
  format?: LogFormat | string;
  loggerLevels?: Record<string, LogLevel | string>;
}
export function configureLogging(config: LoggingConfig): void {
  if (config.level !== undefined) setLogLevel(config.level);
  if (config.format !== undefined) setLogFormat(config.format);
  if (config.loggerLevels !== undefined) setLoggerLevels(config.loggerLevels);
}
function thresholdFor(name: string): LogLevel {
  let key = name;
  while (key) {
    const configured = loggerLevels.get(key);
    if (configured) return configured;
    const dot = key.lastIndexOf(".");
    if (dot < 0) break;
    key = key.slice(0, dot);
  }
  return threshold;
}
export function isLevelEnabled(name: string, level: LogLevel): boolean {
  return ORDER[level] >= ORDER[thresholdFor(name)];
}
export function withLogContext<T>(context: LogContext, fn: () => T): T {
  const parent = logContext.getStore() ?? {};
  return logContext.run({ ...parent, ...context }, fn);
}
export function getLogContext(): LogContext | undefined {
  return logContext.getStore();
}
function stringifyArg(arg: unknown): string {
  if (arg instanceof Error) return `${arg.name || "Error"}: ${arg.message}`;
  if (typeof arg === "string") return arg;
  try {
    if (typeof arg === "object" && arg !== null) return JSON.stringify(arg) ?? String(arg);
  } catch {
  }
  return String(arg);
}
export function formatMessage(fmt: string, args: unknown[] = []): string {
  if (!args.length) return fmt;
  let index = 0;
  const body = String(fmt).replace(/%%|%[sdifjoO]/g, (token) => {
    if (token === "%%") return "%";
    if (index >= args.length) return token;
    const arg = args[index++];
    if (token === "%s") return stringifyArg(arg);
    if (token === "%d" || token === "%i") {
      const n = Number(arg);
      return Number.isFinite(n) ? String(Math.trunc(n)) : stringifyArg(arg);
    }
    if (token === "%f") {
      const n = Number(arg);
      return Number.isFinite(n) ? String(n) : stringifyArg(arg);
    }
    if (token === "%j") {
      try {
        const json = JSON.stringify(arg);
        return json === undefined ? "undefined" : json;
      } catch {
        return "[Circular]";
      }
    }
    try {
      return typeof arg === "string" ? JSON.stringify(arg) : (JSON.stringify(arg) ?? String(arg));
    } catch {
      return stringifyArg(arg);
    }
  });
  if (index < args.length) {
    const rest = args.slice(index).map(stringifyArg).join(" ");
    return rest ? `${body} ${rest}` : body;
  }
  return body;
}
function escapeControlChars(text: string): string {
  return text
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, (ch) => `\\x${ch.charCodeAt(0).toString(16).padStart(2, "0")}`);
}
function sanitizeMessage(text: string): string {
  return escapeControlChars(redactSecrets(text, [], MAX_LOG_MESSAGE_CHARS));
}
function sanitizeStack(text: string): string {
  return redactSecrets(text, [], MAX_LOG_STACK_CHARS)
    .split(/\r?\n/)
    .map(escapeControlChars)
    .join("\n");
}
function toLogError(err: unknown): LogError {
  if (err instanceof Error) {
    return { name: err.name || "Error", message: err.message || String(err), ...(err.stack ? { stack: err.stack } : {}) };
  }
  if (err && typeof err === "object") {
    const e = err as { name?: unknown; message?: unknown; stack?: unknown };
    return {
      name: typeof e.name === "string" && e.name ? e.name : "Error",
      message: typeof e.message === "string" ? e.message : String(err),
      ...(typeof e.stack === "string" ? { stack: e.stack } : {}),
    };
  }
  return { name: "Error", message: String(err) };
}
function sanitizeError(err: LogError): LogError {
  return {
    name: sanitizeMessage(err.name),
    message: sanitizeMessage(err.message),
    ...(err.stack ? { stack: sanitizeStack(err.stack) } : {}),
  };
}
function sanitizeContextValue(value: unknown): unknown {
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return escapeControlChars(redactSecrets(value, [], MAX_CONTEXT_VALUE_CHARS));
  try {
    return escapeControlChars(redactSecrets(JSON.stringify(value) ?? String(value), [], MAX_CONTEXT_VALUE_CHARS));
  } catch {
    return "[unserializable]";
  }
}
function sanitizeContext(context: LogContext): LogContext {
  const out: LogContext = {};
  for (const [key, value] of Object.entries(context)) {
    if (value === undefined) continue;
    if (SENSITIVE_CONTEXT_KEY.test(key)) {
      out[key] = "[REDACTED]";
      continue;
    }
    out[key] = sanitizeContextValue(value);
  }
  return out;
}
function formatContext(context: LogContext | undefined): string {
  if (!context) return "[-]";
  const entries = Object.entries(context);
  if (!entries.length) return "[-]";
  return `[${entries.map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`).join(" ")}]`;
}
export function formatLogRecord(record: LogRecord, fmt: LogFormat = format): string {
  if (fmt === "json") {
    return JSON.stringify({
      time: record.time,
      pid: record.pid,
      level: record.level,
      name: record.name,
      context: record.context ?? {},
      message: record.message,
      ...(record.error ? { error: record.error } : {}),
    });
  }
  const header = `${record.time} ${record.pid} ${record.level} ${record.name} ${formatContext(record.context)}`;
  let output = `${header} ${record.message}`;
  if (record.error?.stack) {
    const stackLines = record.error.stack.split("\n").filter((line) => line.length > 0);
    output = [output, ...stackLines.map((line) => `${header} ${line}`)].join("\n");
  }
  return output;
}
function defaultHandler(record: LogRecord): void {
  const line = formatLogRecord(record);
  if (record.level === "ERROR" || record.level === "CRITICAL") console.error(line);
  else if (record.level === "WARNING") console.warn(line);
  else console.log(line);
}
let handler: LogHandler = defaultHandler;
let pendingFlush: (() => void) | undefined;
export function setLogHandler(h: LogHandler): void {
  if (pendingFlush) {
    const flush = pendingFlush;
    pendingFlush = undefined;
    try {
      flush();
    } catch {
    }
  }
  handler = h;
}
function emit(level: LogLevel, name: string, fmt: string, rawArgs: unknown[], explicitError?: unknown): void {
  if (!isLevelEnabled(name, level)) return;
  let args = rawArgs;
  let error = explicitError;
  if (error === undefined && (level === "ERROR" || level === "CRITICAL")) {
    const idx = args.findIndex((arg) => arg instanceof Error);
    if (idx >= 0) {
      error = args[idx];
      const summary = toLogError(error);
      args = args.slice();
      args[idx] = `${summary.name}: ${summary.message}`;
    }
  }
  const message = sanitizeMessage(formatMessage(fmt, args));
  const store = logContext.getStore();
  const context = store && Object.keys(store).length ? sanitizeContext(store) : undefined;
  const record: LogRecord = {
    time: new Date().toISOString(),
    pid: typeof process !== "undefined" && typeof process.pid === "number" ? process.pid : 0,
    level,
    name,
    message,
    ...(context ? { context } : {}),
    ...(error !== undefined ? { error: sanitizeError(toLogError(error)) } : {}),
  };
  handler(record);
}
export interface Logger {
  debug(fmt: string, ...args: unknown[]): void;
  info(fmt: string, ...args: unknown[]): void;
  warning(fmt: string, ...args: unknown[]): void;
  error(fmt: string, ...args: unknown[]): void;
  critical(fmt: string, ...args: unknown[]): void;
  exception(err: unknown, fmt: string, ...args: unknown[]): void;
  exception(fmt: string, ...args: unknown[]): void;
  isEnabled(level: LogLevel): boolean;
}
const warned = new Set<string>();
export function getLogger(name: string): Logger {
  const log = (level: LogLevel, fmt: string, args: unknown[]): void => {
    emit(level, name, fmt, args);
  };
  return {
    debug: (fmt, ...args) => log("DEBUG", fmt, args),
    info: (fmt, ...args) => log("INFO", fmt, args),
    warning: (fmt, ...args) => log("WARNING", fmt, args),
    error: (fmt, ...args) => log("ERROR", fmt, args),
    critical: (fmt, ...args) => log("CRITICAL", fmt, args),
    exception: ((first: unknown, ...rest: unknown[]) => {
      if (typeof first === "string") {
        emit("ERROR", name, first, rest, new Error(first));
        return;
      }
      const fmt = typeof rest[0] === "string" ? (rest[0] as string) : "Exception";
      emit("ERROR", name, fmt, rest.slice(1), first);
    }) as Logger["exception"],
    isEnabled: (level) => isLevelEnabled(name, level),
  };
}
export function warnOnce(logger: Logger, key: string, fmt: string, ...args: unknown[]): void {
  if (warned.has(key)) return;
  if (!logger.isEnabled("WARNING")) return;
  warned.add(key);
  logger.warning(fmt, ...args);
}
export function resetWarnOnce(): void {
  warned.clear();
}
export function errText(e: unknown): string {
  return (e as Error | undefined)?.message ?? String(e);
}
export function errStack(e: unknown): string {
  return (e as Error | undefined)?.stack ?? errText(e);
}
export interface HostLogger {
  debug?: (message: string) => void;
  info?: (message: string) => void;
  warn?: (message: string) => void;
  error?: (message: string) => void;
  critical?: (message: string) => void;
}
const BATCH_FLUSH_MS = 1000;
const BATCH_MAX_LINES = 500;
function dispatchToHost(logger: HostLogger, record: LogRecord): void {
  const line = formatLogRecord(record);
  const write = (fn: ((message: string) => void) | undefined): void => {
    if (fn) {
      fn(line);
    } else if (record.level === "ERROR" || record.level === "CRITICAL") {
      console.error(line);
    } else if (record.level === "WARNING") {
      console.warn(line);
    } else {
      console.log(line);
    }
  };
  if (record.level === "DEBUG") write(logger.debug ?? logger.info);
  else if (record.level === "INFO") write(logger.info);
  else if (record.level === "WARNING") write(logger.warn);
  else if (record.level === "ERROR") write(logger.error);
  else write(logger.critical ?? logger.error);
}
export function setBatchedHostLogger(logger: HostLogger, flushMs = BATCH_FLUSH_MS): () => void {
  const queue: LogRecord[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const flush = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!queue.length) return;
    const records = queue.splice(0, queue.length);
    for (const record of records) {
      try {
        dispatchToHost(logger, record);
      } catch {
      }
    }
  };
  const push = (record: LogRecord): void => {
    if (disposed) return;
    queue.push(record);
    if (record.level === "ERROR" || record.level === "CRITICAL") {
      flush();
      return;
    }
    if (queue.length >= BATCH_MAX_LINES) {
      flush();
      return;
    }
    if (!timer) {
      timer = setTimeout(flush, Math.max(50, flushMs));
      try {
        timer.unref?.();
      } catch {
      }
    }
  };
  setLogHandler(push);
  pendingFlush = flush;
  return () => {
    disposed = true;
    flush();
    if (pendingFlush === flush) pendingFlush = undefined;
  };
}
export function setHostLogger(logger: HostLogger): void {
  setLogHandler((record) => dispatchToHost(logger, record));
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