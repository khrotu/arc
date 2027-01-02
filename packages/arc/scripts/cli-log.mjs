const ORDER = { DEBUG: 10, INFO: 20, WARNING: 30, ERROR: 40, CRITICAL: 50 };
const names = Object.keys(ORDER);
const levelFromEnv = (process.env.ARC_LOG_LEVEL ?? "INFO").toUpperCase();
const threshold = names.includes(levelFromEnv) ? levelFromEnv : "INFO";
function stringify(value) {
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (typeof value === "string") return value;
  try {
    return typeof value === "object" && value !== null ? JSON.stringify(value) : String(value);
  } catch {
    return String(value);
  }
}
function formatMessage(fmt, args = []) {
  if (!args.length) return fmt;
  let index = 0;
  const body = String(fmt).replace(/%%|%[sdifjoO]/g, (token) => {
    if (token === "%%") return "%";
    if (index >= args.length) return token;
    const arg = args[index++];
    if (token === "%s") return stringify(arg);
    if (token === "%d" || token === "%i") {
      const n = Number(arg);
      return Number.isFinite(n) ? String(Math.trunc(n)) : stringify(arg);
    }
    if (token === "%f") {
      const n = Number(arg);
      return Number.isFinite(n) ? String(n) : stringify(arg);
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
      return stringify(arg);
    }
  });
  if (index < args.length) {
    const rest = args.slice(index).map(stringify).join(" ");
    return rest ? `${body} ${rest}` : body;
  }
  return body;
}
export function createCliLogger(name) {
  const write = (level, fmt, args) => {
    if (ORDER[level] < ORDER[threshold]) return;
    const line = `${new Date().toISOString()} ${process.pid} ${level} ${name} ${formatMessage(fmt, args)}`;
    if (level === "ERROR" || level === "CRITICAL" || level === "WARNING") process.stderr.write(`${line}\n`);
    else process.stdout.write(`${line}\n`);
  };
  return {
    debug: (fmt, ...args) => write("DEBUG", fmt, args),
    info: (fmt, ...args) => write("INFO", fmt, args),
    warning: (fmt, ...args) => write("WARNING", fmt, args),
    error: (fmt, ...args) => write("ERROR", fmt, args),
    critical: (fmt, ...args) => write("CRITICAL", fmt, args),
  };
}
