// Unit tests for the environment config loader.
//
//   node tests/config.test.mjs      (Node 24+ strips TypeScript types natively; no dependencies)

import assert from "node:assert/strict";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { loadEnvConfig } = await import(pathToFileURL(path.join(root, "src/config/env.ts")).href);

let passed = 0;
const test = (name, fn) => {
  fn();
  passed++;
  console.log(`ok  ${name}`);
};

test("defaults", () => {
  const c = loadEnvConfig({});
  assert.equal(c.port, 3551);
  assert.equal(c.xmppPort, 5222);
  assert.equal(c.xmppPublicPort, 5222);
  assert.equal(c.publicHost, undefined);
  assert.equal(c.xmppTls, false);
});

test("ATLAS_PORT wins over PORT", () => {
  assert.equal(loadEnvConfig({ ATLAS_PORT: "4000", PORT: "5000" }).port, 4000);
  assert.equal(loadEnvConfig({ PORT: "5000" }).port, 5000);
});

test("TLS proxy setup: public port and host", () => {
  const c = loadEnvConfig({
    XMPP_PORT: "5223",
    XMPP_PUBLIC_PORT: "5222",
    XMPP_HOST: "play.example.com",
    XMPP_TLS: "true",
  });
  assert.deepEqual(
    [c.xmppPort, c.xmppPublicPort, c.xmppHost, c.xmppTls],
    [5223, 5222, "play.example.com", true]
  );
});

test("XMPP_HOST falls back to PUBLIC_HOST; public port to xmpp port", () => {
  const c = loadEnvConfig({ PUBLIC_HOST: "1.2.3.4", XMPP_PORT: "6000" });
  assert.equal(c.xmppHost, "1.2.3.4");
  assert.equal(c.xmppPublicPort, 6000);
});

test("every invalid value is reported in one error", () => {
  assert.throws(
    () => loadEnvConfig({ PORT: "abc", XMPP_PORT: "70000", XMPP_TLS: "maybe" }),
    (err) =>
      /PORT must be/.test(err.message) &&
      /XMPP_PORT must be/.test(err.message) &&
      /XMPP_TLS must be/.test(err.message)
  );
});

test("port 0 and fractions are rejected", () => {
  assert.throws(() => loadEnvConfig({ PORT: "0" }), /PORT must be/);
  assert.throws(() => loadEnvConfig({ PORT: "80.5" }), /PORT must be/);
});

console.log(`\n${passed} passed`);
