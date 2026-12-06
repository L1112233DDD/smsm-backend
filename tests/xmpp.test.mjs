// Unit tests for the XMPP hub and hotfix writer.
//
//   node tests/xmpp.test.mjs        (Node 22.6+; no dependencies, Bun not required)
//
// The sources use extensionless imports (fine for Bun), so they are staged into
// a temp folder with explicit ".ts" specifiers before being imported.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const stage = fs.mkdtempSync(path.join(os.tmpdir(), "smsm-xmpp-"));
fs.writeFileSync(path.join(stage, "package.json"), '{"type":"module"}');
fs.copyFileSync(path.join(root, "src/utils/xmpp/stanza.ts"), path.join(stage, "stanza.ts"));
fs.writeFileSync(
  path.join(stage, "xmpp.ts"),
  fs.readFileSync(path.join(root, "src/utils/xmpp/xmpp.ts"), "utf8").replace('from "./stanza"', 'from "./stanza.ts"')
);

const { XmppHub, ensureXmppHotfix } = await import(pathToFileURL(path.join(stage, "xmpp.ts")).href);
const { parseXml, text } = await import(pathToFileURL(path.join(stage, "stanza.ts")).href);

let passed = 0;
const ok = (name, fn) => {
  try {
    fn();
    passed++;
    console.log("PASS", name);
  } catch (e) {
    console.log("FAIL", name, "\n   ", e.message);
    process.exitCode = 1;
  }
};

// ---- parser ----
ok("parse self-closing open", () => {
  const n = parseXml('<open xmlns="urn:ietf:params:xml:ns:xmpp-framing" to="prod.ol.epicgames.com" version="1.0"/>');
  assert.equal(n.name, "open");
  assert.equal(n.attrs.to, "prod.ol.epicgames.com");
});
ok("parse bind iq", () => {
  const n = parseXml('<iq type="set" id="_xmpp_bind1" xmlns="jabber:client"><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"><resource>V2:Fortnite:WIN::ABC</resource></bind></iq>');
  assert.equal(n.children[0].children[0].content, "V2:Fortnite:WIN::ABC");
});
ok("parse presence json status with quotes", () => {
  const n = parseXml('<presence><status>{"Status":"Playing","bIsPlaying":true}</status></presence>');
  assert.equal(n.children[0].content, '{"Status":"Playing","bIsPlaying":true}');
});
ok("parse entities in text", () => {
  const n = parseXml("<message><body>a &amp; b &lt;c&gt;</body></message>");
  assert.equal(n.children[0].content, "a & b <c>");
});
ok("build keeps quotes unescaped in text", () => {
  assert.equal(text("status", '{"a":1}'), '<status>{"a":1}</status>');
});
ok("garbage returns null", () => assert.equal(parseXml("not xml"), null));

// ---- hub ----
const fake = () => {
  const out = [];
  const s = { out, closed: false, send: (d) => out.push(d), close: () => (s.closed = true) };
  return s;
};
const hub = new XmppHub(() => {});
const b64 = (account) => Buffer.from("\u0000" + account + "\u0000token").toString("base64");

function login(account) {
  const sock = fake();
  const session = hub.createSession(sock);
  hub.handleMessage(session, '<open xmlns="urn:ietf:params:xml:ns:xmpp-framing" to="prod.ol.epicgames.com" version="1.0"/>');
  hub.handleMessage(session, '<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl" mechanism="PLAIN">' + b64(account) + "</auth>");
  hub.handleMessage(session, '<open xmlns="urn:ietf:params:xml:ns:xmpp-framing" to="prod.ol.epicgames.com" version="1.0"/>');
  hub.handleMessage(session, '<iq type="set" id="_xmpp_bind1" xmlns="jabber:client"><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"><resource>R1</resource></bind></iq>');
  hub.handleMessage(session, '<iq type="set" id="_xmpp_session1" xmlns="jabber:client"><session xmlns="urn:ietf:params:xml:ns:xmpp-session"/></iq>');
  return { sock, session };
}

const a = login("owner");
ok("handshake sends open, features, success, bind, session", () => {
  const all = a.sock.out.join("\n");
  assert.match(all, /<open [^>]*from="prod.ol.epicgames.com"/);
  assert.match(all, /<mechanism>PLAIN<\/mechanism>/);
  assert.match(all, /<success xmlns="urn:ietf:params:xml:ns:xmpp-sasl"\/>/);
  assert.match(all, /<jid>owner@prod.ol.epicgames.com\/R1<\/jid>/);
  assert.match(all, /<bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"\/>/);
});
ok("online count is 1", () => assert.equal(hub.onlineCount, 1));

ok("lobby message is echoed back to sender (instant outfit update)", () => {
  a.sock.out.length = 0;
  const body = '{"type":"com.epicgames.party.memberdata_updated","payload":{"x":1}}';
  hub.handleMessage(a.session, '<message to="owner@prod.ol.epicgames.com" id="m1" xmlns="jabber:client"><body>' + body + "</body></message>");
  assert.equal(a.sock.out.length, 1);
  assert.ok(a.sock.out[0].includes(body), a.sock.out[0]);
  assert.match(a.sock.out[0], /to="owner@prod.ol.epicgames.com\/R1"/);
});
ok("presence broadcast reaches everyone online", () => {
  a.sock.out.length = 0;
  hub.handleMessage(a.session, '<presence xmlns="jabber:client"><status>{"Status":"In Lobby"}</status></presence>');
  assert.equal(a.sock.out.length, 1);
  assert.match(a.sock.out[0], /type="available"/);
});

const b = login("host");
ok("second client sees first client's presence", () => {
  assert.ok(b.sock.out.join("").includes('{"Status":"In Lobby"}'));
});
ok("chat is delivered to the other player only", () => {
  a.sock.out.length = 0;
  b.sock.out.length = 0;
  hub.handleMessage(a.session, '<message to="host@prod.ol.epicgames.com" type="chat" xmlns="jabber:client"><body>hi &amp; bye</body></message>');
  assert.equal(b.sock.out.length, 1);
  assert.ok(b.sock.out[0].includes("<body>hi &amp; bye</body>"), b.sock.out[0]);
  assert.equal(a.sock.out.length, 0);
});
ok("party invitation is forwarded", () => {
  b.sock.out.length = 0;
  hub.handleMessage(a.session, '<message to="host@prod.ol.epicgames.com" id="i1" xmlns="jabber:client"><body>{"type":"com.epicgames.party.invitation"}</body></message>');
  assert.equal(b.sock.out.length, 1);
});
ok("duplicate login replaces the old connection instead of failing", () => {
  const a2 = login("owner");
  assert.equal(a.sock.closed, true);
  assert.equal(hub.onlineCount, 2);
  assert.match(a2.sock.out.join(""), /<success /);
});
ok("closing an already replaced session is a no-op", () => {
  b.sock.out.length = 0;
  hub.handleClose(a.session);
  assert.equal(b.sock.out.length, 0);
});
ok("bad SASL payload closes the stream", () => {
  const s = fake();
  const sess = hub.createSession(s);
  hub.handleMessage(sess, '<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl">' + Buffer.from("nonsense").toString("base64") + "</auth>");
  assert.equal(s.closed, true);
});
ok("injection in account id is rejected", () => {
  const s = fake();
  const sess = hub.createSession(s);
  hub.handleMessage(sess, '<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl">' + Buffer.from('\u0000a"><x/>\u0000t').toString("base64") + "</auth>");
  assert.equal(s.closed, true);
});
ok("unauthenticated message is rejected", () => {
  const s = fake();
  const sess = hub.createSession(s);
  hub.handleMessage(sess, "<message><body>{}</body></message>");
  assert.equal(s.closed, true);
});
ok("oversize frame is rejected", () => {
  const s = fake();
  const sess = hub.createSession(s);
  hub.handleMessage(sess, "<message>" + "x".repeat(70000) + "</message>");
  assert.equal(s.closed, true);
});

// ---- hotfix writer ----
const ini = path.join(stage, "DefaultEngine.ini");
fs.writeFileSync(ini, "[Core.Log]\nLogX=NoLogging\n\n[OnlineSubsystemMcp]\nbUsePartySystemV2=false \n");
ok("hotfix block is written", () => {
  assert.equal(ensureXmppHotfix("2.24.50.193", 5555, ini), true);
  const t = fs.readFileSync(ini, "utf8");
  assert.match(t, /ServerAddr="ws:\/\/2.24.50.193"/);
  assert.match(t, /ServerPort=5555/);
  assert.match(t, /\[Core.Log\]/);
});
ok("hotfix is idempotent", () => {
  const before = fs.readFileSync(ini, "utf8");
  assert.equal(ensureXmppHotfix("2.24.50.193", 5555, ini), false);
  assert.equal(fs.readFileSync(ini, "utf8"), before);
});
ok("hotfix updates host without duplicating", () => {
  assert.equal(ensureXmppHotfix("example.org", 6000, ini), true);
  const t = fs.readFileSync(ini, "utf8");
  assert.equal((t.match(/SMSM-XMPP-BEGIN/g) || []).length, 1);
  assert.match(t, /ws:\/\/example.org/);
  assert.doesNotMatch(t, /2.24.50.193/);
});
ok("repository hotfix file takes the block", () => {
  const copy = path.join(stage, "repo-copy.ini");
  fs.copyFileSync(path.join(root, "static/hotfixes/DefaultEngine.ini"), copy);
  assert.equal(ensureXmppHotfix("2.24.50.193", 5555, copy), true);
  assert.match(fs.readFileSync(copy, "utf8"), /\[Core.Log\][\s\S]*\[OnlineSubsystemMcp.Xmpp Prod\]/);
});

fs.rmSync(stage, { recursive: true, force: true });
console.log(passed + " passed" + (process.exitCode ? " (with failures)" : ""));
