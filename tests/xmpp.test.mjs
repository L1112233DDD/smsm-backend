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

fs.writeFileSync(
  path.join(stage, "tcp.ts"),
  fs
    .readFileSync(path.join(root, "src/utils/xmpp/tcp.ts"), "utf8")
    .replace('from "./stanza"', 'from "./stanza.ts"')
    .replace('from "./xmpp"', 'from "./xmpp.ts"')
);

const { XmppHub, ensureXmppHotfix, xmppHotfixBlock, applyXmppBlock } = await import(
  pathToFileURL(path.join(stage, "xmpp.ts")).href
);
const { parseXml, text, StreamSplitter } = await import(pathToFileURL(path.join(stage, "stanza.ts")).href);
const { XmppTcpConnection } = await import(pathToFileURL(path.join(stage, "tcp.ts")).href);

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

// ---- TCP stream framing ----
const HEADER = "<?xml version='1.0'?><stream:stream to='prod.ol.epicgames.com' xmlns='jabber:client' xmlns:stream='http://etherx.jabber.org/streams' version='1.0'>";
const BIND = '<iq type="set" id="_xmpp_bind1" xmlns="jabber:client"><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"><resource>V2:Fortnite:WIN::ABC</resource></bind></iq>';

ok("splitter: open, stanza and close in one chunk", () => {
  const s = new StreamSplitter();
  const ev = s.push(HEADER + "<presence/>" + BIND + "</stream:stream>");
  assert.deepEqual(ev.map((e) => e.kind), ["open", "stanza", "stanza", "close"]);
  assert.equal(ev[2].raw, BIND);
});
ok("splitter: byte-by-byte delivery gives the same events", () => {
  const whole = new StreamSplitter().push(HEADER + BIND + "<presence><status>{\"a\":1}</status></presence>");
  const s = new StreamSplitter();
  const piecewise = [];
  for (const ch of HEADER + BIND + "<presence><status>{\"a\":1}</status></presence>") piecewise.push(...s.push(ch));
  assert.deepEqual(piecewise, whole);
  assert.equal(whole.length, 3);
});
ok("splitter: nested elements stay inside one stanza", () => {
  const ev = new StreamSplitter().push(HEADER + "<message><body><b>x</b></body></message>");
  assert.equal(ev.length, 2);
  assert.equal(ev[1].raw, "<message><body><b>x</b></body></message>");
});
ok("splitter: whitespace keepalives are ignored", () => {
  const ev = new StreamSplitter().push(HEADER + " \n \n");
  assert.deepEqual(ev.map((e) => e.kind), ["open"]);
});
ok("splitter: runaway input throws instead of growing forever", () => {
  const s = new StreamSplitter(1024);
  s.push(HEADER);
  assert.throws(() => s.push("<message>" + "x".repeat(4096)));
});

function tcpClient() {
  const written = [];
  const sock = { written, ended: false, write: (d) => written.push(d), end: () => (sock.ended = true) };
  const conn = new XmppTcpConnection(hub, sock);
  const send = (s, step = 7) => {
    const bytes = new TextEncoder().encode(s);
    for (let i = 0; i < bytes.length; i += step) conn.onData(bytes.subarray(i, i + step));
  };
  return { sock, conn, send, out: () => written.join("") };
}

ok("tcp: full Season 1 style handshake, fragmented into 7-byte chunks", () => {
  const c = tcpClient();
  c.send(HEADER);
  assert.match(c.out(), /^<\?xml version="1.0"\?><stream:stream [^>]*from="prod.ol.epicgames.com"/);
  assert.match(c.out(), /<mechanism>PLAIN<\/mechanism>/);
  assert.doesNotMatch(c.out(), /starttls|compression/);

  c.send('<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl" mechanism="PLAIN">' + b64("tcpowner") + "</auth>");
  assert.match(c.out(), /<success xmlns="urn:ietf:params:xml:ns:xmpp-sasl"\/>/);

  c.sock.written.length = 0;
  c.send(HEADER); // stream restart after SASL
  assert.match(c.out(), /<stream:stream /);
  assert.match(c.out(), /<bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"\/>/);
  assert.match(c.out(), /<session xmlns="urn:ietf:params:xml:ns:xmpp-session"\/>/);
  assert.doesNotMatch(c.out(), /mechanism/);

  c.sock.written.length = 0;
  c.send(BIND);
  assert.match(c.out(), /<jid>tcpowner@prod.ol.epicgames.com\/V2:Fortnite:WIN::ABC<\/jid>/);
  c.send('<iq type="set" id="_xmpp_session1" xmlns="jabber:client"><session xmlns="urn:ietf:params:xml:ns:xmpp-session"/></iq>');
  assert.match(c.out(), /id="_xmpp_session1"/);

  c.sock.written.length = 0;
  const body = '{"type":"com.epicgames.party.memberdata_updated","payload":{"outfit":"CID_001"}}';
  c.send('<message to="tcpowner@prod.ol.epicgames.com" id="m1" xmlns="jabber:client"><body>' + body + "</body></message>");
  assert.ok(c.out().includes(body));
  c.conn.onClose();
});
ok("tcp: multi-byte characters split across chunks survive", () => {
  const c = tcpClient();
  c.send(HEADER);
  c.send('<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl" mechanism="PLAIN">' + b64("arabic") + "</auth>");
  c.send(HEADER);
  c.send(BIND);
  c.sock.written.length = 0;
  const body = '{"type":"com.epicgames.party.x","n":"مرحبا"}';
  c.send('<message to="arabic@prod.ol.epicgames.com" id="m2" xmlns="jabber:client"><body>' + body + "</body></message>", 3);
  assert.ok(c.out().includes("مرحبا"), c.out());
  c.conn.onClose();
});
ok("tcp: </stream:stream> from the client closes the socket cleanly", () => {
  const c = tcpClient();
  c.send(HEADER);
  c.send("</stream:stream>");
  assert.equal(c.sock.ended, true);
  assert.match(c.out(), /<\/stream:stream>$/);
});
ok("tcp: wrong SASL payload ends the stream", () => {
  const c = tcpClient();
  c.send(HEADER);
  c.send('<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl">' + Buffer.from("nonsense").toString("base64") + "</auth>");
  assert.equal(c.sock.ended, true);
});
ok("tcp: a TCP client and a WebSocket client can chat with each other", () => {
  const w = login("wsfriend");
  const c = tcpClient();
  c.send(HEADER);
  c.send('<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl" mechanism="PLAIN">' + b64("tcpfriend") + "</auth>");
  c.send(HEADER);
  c.send(BIND);
  w.sock.out.length = 0;
  c.send('<message to="wsfriend@prod.ol.epicgames.com" type="chat" xmlns="jabber:client"><body>hello</body></message>');
  assert.equal(w.sock.out.length, 1);
  assert.ok(w.sock.out[0].includes("<body>hello</body>"));
  c.conn.onClose();
});

// ---- hotfix address format per transport ----
ok("tcp hotfix uses a bare host, ws hotfix a ws:// address", () => {
  const tcp = xmppHotfixBlock("2.24.50.193", 5222, "tcp");
  assert.match(tcp, /ServerAddr="2.24.50.193"/);
  assert.doesNotMatch(tcp, /ws:\/\//);
  assert.doesNotMatch(tcp, /bEnableWebsockets/);
  assert.match(xmppHotfixBlock("2.24.50.193", 5555, "ws"), /ServerAddr="ws:\/\/2.24.50.193"[\s\S]*bEnableWebsockets=true/);
});
ok("tls hotfix enables SSL, sets the domain and disables websockets", () => {
  const tls = xmppHotfixBlock("play.example.com", 5222, "tcp", true);
  assert.equal((tls.match(/bUseSSL=true/g) || []).length, 2);
  assert.equal((tls.match(/Domain="play.example.com"/g) || []).length, 2);
  assert.match(tls, /ServerAddr="play.example.com"/);
  assert.match(tls, /\[XMPP\]\s*bEnableWebsockets=false/);
  assert.match(tls, /bEnableXmppChat=true/);
  assert.doesNotMatch(xmppHotfixBlock("h", 5222, "tcp"), /bUseSSL=true/);
  assert.doesNotMatch(xmppHotfixBlock("h", 5555, "ws", true), /bUseSSL=true/);
});
ok("per-request rewrite swaps the block without duplicating it", () => {
  const base = "[Core.Log]\nLogX=NoLogging\n";
  const wsFile = applyXmppBlock(base, xmppHotfixBlock("h", 5555, "ws"));
  const tcpFile = applyXmppBlock(wsFile, xmppHotfixBlock("h", 5222, "tcp"));
  assert.equal((tcpFile.match(/SMSM-XMPP-BEGIN/g) || []).length, 1);
  assert.match(tcpFile, /ServerAddr="h"/);
  assert.doesNotMatch(tcpFile, /ws:\/\//);
  assert.match(tcpFile, /\[Core.Log\]/);
});

fs.rmSync(stage, { recursive: true, force: true });
console.log(passed + " passed" + (process.exitCode ? " (with failures)" : ""));
