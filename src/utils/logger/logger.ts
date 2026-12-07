// Leveled logger.
//
// Previously `debug` and `error` were no-ops, which hid every route-load and
// runtime failure. They now honour LOG_LEVEL (debug|info|warn|error|silent,
// default info) and LOG_FORMAT (pretty|json). The original helpers (backend,
// startup, bot) are kept so existing call sites keep working.
//
// No imports on purpose: this file is unit-tested with plain Node.

const ORDER = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 } as const;
type Level = keyof typeof ORDER;

function currentLevel(): Level {
  const raw = (process.env.LOG_LEVEL || "info").trim().toLowerCase();
  return raw in ORDER ? (raw as Level) : "info";
}

function isJson(): boolean {
  return (process.env.LOG_FORMAT || "").trim().toLowerCase() === "json";
}

function render(arg: unknown): string {
  if (arg instanceof Error) return arg.stack || `${arg.name}: ${arg.message}`;
  if (typeof arg === "string") return arg;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*m/g;

function emit(level: Exclude<Level, "silent">, tag: string, color: string, args: unknown[]) {
  if (ORDER[level] < ORDER[currentLevel()]) return;
  const text = args.map(render).join(" ");
  const sink = level === "error" ? console.error : level === "warn" ? console.warn : console.log;

  if (isJson()) {
    sink(
      JSON.stringify({
        time: new Date().toISOString(),
        level,
        tag,
        message: text.replace(ANSI, ""),
      })
    );
    return;
  }
  sink(`\x1b[37m[${color}${tag}\x1b[0m\x1b[37m]\x1b[0m`, text);
}

export default {
  backend: (...messages: unknown[]) => emit("info", "BACKEND", "\x1b[96m", messages),
  startup: (...messages: unknown[]) => emit("info", "STARTUP", "\x1b[32m", messages),
  bot: (...messages: unknown[]) => emit("info", "BOT", "\x1b[36m", messages),
  info: (...messages: unknown[]) => emit("info", "INFO", "\x1b[96m", messages),
  warn: (...messages: unknown[]) => emit("warn", "WARN", "\x1b[33m", messages),
  debug: (...messages: unknown[]) => emit("debug", "DEBUG", "\x1b[90m", messages),
  error: (...messages: unknown[]) => emit("error", "ERROR", "\x1b[31m", messages),
};
