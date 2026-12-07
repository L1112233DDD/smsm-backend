// Unit tests for the config loader and the leveled logger.
//
//   node tests/config.test.mjs      (Node 24+ strips TypeScript types natively; no dependencies)

import assert from "node:assert/strict";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { loadConfig } = await import(pathToFileURL(path.join(root, "src/config/env.ts")).href);
const logger = (await import(pathToFileURL(path.join(root, "src/utils/logger/logger.ts")).href)).default;

let passed = 0;
const test = (name, fn) => {
  fn();
  passed++;
  console.log(`ok  ${name}`);
};

// ---- config -----------------------------------------------------------
test("defaults", () => {
  const c = loadConfig({}, true);
  assert.equal(c.port, 3551);
  assert.equal(c.matchmakingPort, 5555);
  assert.equal(c.xmppPort, 5222);
  assert.equal(c.publicHost, "127.0.0.1");
  assert.equal(c.logLevel, "info");
  assert.equal(c.logFormat, "pretty");
});

test("terminal => interactive, no terminal => headless", () => {
  assert.equal(loadConfig({}, true).headless, false);
  assert.equal(loadConfig({}, false).headless, true);
});

test("SMSM_HEADLESS overrides terminal detection", () => {
  assert.equal(loadConfig({ SMSM_HEADLESS: "true" }, true).headless, true);
  assert.equal(loadConfig({ SMSM_HEADLESS: "0" }, false).headless, false);
});

test("headless skips the update gate by default, flag overrides", () => {
  assert.equal(loadConfig({}, false).skipUpdateCheck, true);
  assert.equal(loadConfig({}, true).skipUpdateCheck, false);
  assert.equal(loadConfig({ SMSM_SKIP_UPDATE_CHECK: "yes" }, true).skipUpdateCheck, true);
  assert.equal(loadConfig({ SMSM_SKIP_UPDATE_CHECK: "no" }, false).skipUpdateCheck, false);
});

test("ports are parsed", () => {
  const c = loadConfig({ PORT: "8080", MATCHMAKING_PORT: "6000", XMPP_PORT: "5223" }, true);
  assert.deepEqual([c.port, c.matchmakingPort, c.xmppPort], [8080, 6000, 5223]);
});

test("every invalid value is reported in one error", () => {
  assert.throws(
    () => loadConfig({ PORT: "abc", XMPP_PORT: "70000", LOG_LEVEL: "loud", LOG_FORMAT: "xml" }, true),
    (err) =>
      /PORT must be/.test(err.message) &&
      /XMPP_PORT must be/.test(err.message) &&
      /LOG_LEVEL must be/.test(err.message) &&
      /LOG_FORMAT must be/.test(err.message)
  );
});

test("port 0 and fractions are rejected", () => {
  assert.throws(() => loadConfig({ PORT: "0" }, true), /PORT must be/);
  assert.throws(() => loadConfig({ PORT: "80.5" }, true), /PORT must be/);
});

// ---- logger -----------------------------------------------------------
function capture(fn) {
  const lines = { log: [], warn: [], error: [] };
  const orig = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(lines)) console[k] = (...a) => lines[k].push(a.join(" "));
  try {
    fn();
  } finally {
    Object.assign(console, orig);
  }
  return lines;
}

test("errors are no longer swallowed", () => {
  delete process.env.LOG_LEVEL;
  const out = capture(() => logger.error("boom", new Error("bad")));
  assert.equal(out.error.length, 1);
  assert.match(out.error[0], /boom/);
  assert.match(out.error[0], /bad/);
});

test("debug is hidden at info, shown at debug", () => {
  process.env.LOG_LEVEL = "info";
  assert.equal(capture(() => logger.debug("x")).log.length, 0);
  process.env.LOG_LEVEL = "debug";
  assert.equal(capture(() => logger.debug("x")).log.length, 1);
});

test("silent suppresses everything", () => {
  process.env.LOG_LEVEL = "silent";
  const out = capture(() => {
    logger.backend("a");
    logger.warn("b");
    logger.error("c");
  });
  assert.equal(out.log.length + out.warn.length + out.error.length, 0);
});

test("json format is one parseable line without ANSI codes", () => {
  process.env.LOG_LEVEL = "info";
  process.env.LOG_FORMAT = "json";
  const out = capture(() => logger.backend("\x1b[35mhello\x1b[0m world"));
  const rec = JSON.parse(out.log[0]);
  assert.equal(rec.level, "info");
  assert.equal(rec.message, "hello world");
  assert.ok(!Number.isNaN(Date.parse(rec.time)));
  delete process.env.LOG_FORMAT;
});

console.log(`\n${passed} passed`);
