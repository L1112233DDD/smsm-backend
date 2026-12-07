// Central, validated runtime configuration.
//
// Every environment variable the backend reads lives here so a typo or a bad
// value fails at startup with one clear message instead of surfacing later as a
// confusing socket error. The module has no imports so it can be unit-tested
// with plain Node (see tests/config.test.mjs).

export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";
export type LogFormat = "pretty" | "json";

export interface AppConfig {
  /** HTTP API port (PORT, default 3551). */
  port: number;
  /** WebSocket matchmaking / XMPP-over-WebSocket port (MATCHMAKING_PORT, default 5555). */
  matchmakingPort: number;
  /** Plain-TCP XMPP port for Season 1-4 clients (XMPP_PORT, default 5222). */
  xmppPort: number;
  /** Host written into the served XMPP hotfix (PUBLIC_HOST, default 127.0.0.1). */
  publicHost: string;
  /** True when there is no interactive terminal: no menu, no banner, no update gate. */
  headless: boolean;
  /** Skip the upstream "new version available" gate (SMSM_SKIP_UPDATE_CHECK). */
  skipUpdateCheck: boolean;
  logLevel: LogLevel;
  logFormat: LogFormat;
}

const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error", "silent"];

function parseBool(value: string | undefined): boolean | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const v = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  return undefined;
}

function parsePort(
  name: string,
  value: string | undefined,
  fallback: number,
  problems: string[]
): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    problems.push(`${name} must be an integer between 1 and 65535 (got "${value}")`);
    return fallback;
  }
  return n;
}

/**
 * Build the configuration from an environment object.
 * Throws one Error listing every invalid variable.
 */
export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  hasTerminal = false
): AppConfig {
  const problems: string[] = [];

  const port = parsePort("PORT", env.PORT, 3551, problems);
  const matchmakingPort = parsePort("MATCHMAKING_PORT", env.MATCHMAKING_PORT, 5555, problems);
  const xmppPort = parsePort("XMPP_PORT", env.XMPP_PORT, 5222, problems);

  const levelRaw = (env.LOG_LEVEL || "info").trim().toLowerCase();
  let logLevel: LogLevel = "info";
  if ((LOG_LEVELS as readonly string[]).includes(levelRaw)) {
    logLevel = levelRaw as LogLevel;
  } else {
    problems.push(`LOG_LEVEL must be one of ${LOG_LEVELS.join(", ")} (got "${env.LOG_LEVEL}")`);
  }

  const formatRaw = (env.LOG_FORMAT || "pretty").trim().toLowerCase();
  let logFormat: LogFormat = "pretty";
  if (formatRaw === "pretty" || formatRaw === "json") {
    logFormat = formatRaw;
  } else {
    problems.push(`LOG_FORMAT must be "pretty" or "json" (got "${env.LOG_FORMAT}")`);
  }

  const headlessFlag = parseBool(env.SMSM_HEADLESS);
  if (env.SMSM_HEADLESS && headlessFlag === undefined) {
    problems.push(`SMSM_HEADLESS must be true/false (got "${env.SMSM_HEADLESS}")`);
  }
  const headless = headlessFlag ?? !hasTerminal;

  const skipFlag = parseBool(env.SMSM_SKIP_UPDATE_CHECK);
  if (env.SMSM_SKIP_UPDATE_CHECK && skipFlag === undefined) {
    problems.push(`SMSM_SKIP_UPDATE_CHECK must be true/false (got "${env.SMSM_SKIP_UPDATE_CHECK}")`);
  }

  if (problems.length > 0) {
    throw new Error(`Invalid configuration:\n  - ${problems.join("\n  - ")}`);
  }

  return {
    port,
    matchmakingPort,
    xmppPort,
    publicHost: (env.PUBLIC_HOST || "127.0.0.1").trim(),
    headless,
    skipUpdateCheck: skipFlag ?? headless,
    logLevel,
    logFormat,
  };
}
