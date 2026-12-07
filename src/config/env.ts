// Validated environment configuration for the SMSM additions (XMPP chat, TLS).
//
// ATLAS' own settings stay in config.ini (see ./config.ts); this module only
// covers environment variables so a typo fails at startup with one clear
// message instead of a confusing socket error. No imports, so it is
// unit-tested with plain Node (tests/config.test.mjs).

export interface EnvConfig {
  /** HTTP API port (ATLAS_PORT, then PORT, default 3551). */
  port: number;
  /** Plain-TCP XMPP port for Season 1-4 clients (XMPP_PORT, default 5222). */
  xmppPort: number;
  /** Host written into the XMPP hotfixes (PUBLIC_HOST); undefined = derive from matchmaker URL. */
  publicHost: string | undefined;
  /** Season 1 TLS: advertise a TLS hotfix (XMPP_TLS=true). */
  xmppTls: boolean;
  /** TLS domain the client verifies (XMPP_HOST, falls back to PUBLIC_HOST). */
  xmppHost: string | undefined;
  /** Port clients connect to when a TLS proxy fronts XMPP (XMPP_PUBLIC_PORT, default = xmppPort). */
  xmppPublicPort: number;
}

function parseBool(name: string, value: string | undefined, problems: string[]): boolean {
  if (value === undefined || value.trim() === "") return false;
  const v = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  problems.push(`${name} must be true/false (got "${value}")`);
  return false;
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

/** Build the configuration. Throws one Error listing every invalid variable. */
export function loadEnvConfig(env: Record<string, string | undefined> = process.env): EnvConfig {
  const problems: string[] = [];

  const portSource = env.ATLAS_PORT?.trim() ? "ATLAS_PORT" : "PORT";
  const port = parsePort(portSource, env[portSource], 3551, problems);
  const xmppPort = parsePort("XMPP_PORT", env.XMPP_PORT, 5222, problems);
  const xmppPublicPort = parsePort("XMPP_PUBLIC_PORT", env.XMPP_PUBLIC_PORT, xmppPort, problems);
  const xmppTls = parseBool("XMPP_TLS", env.XMPP_TLS, problems);

  if (problems.length > 0) {
    throw new Error(`Invalid configuration:\n  - ${problems.join("\n  - ")}`);
  }

  const publicHost = env.PUBLIC_HOST?.trim() || undefined;
  return {
    port,
    xmppPort,
    publicHost,
    xmppTls,
    xmppHost: env.XMPP_HOST?.trim() || publicHost,
    xmppPublicPort,
  };
}
