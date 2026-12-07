import fs from "node:fs";
import path from "node:path";
import { build, child, parseXml, text, type XmlNode } from "./stanza";

// XMPP-over-WebSocket hub for the Fortnite client (chat, presence, party v1).
// Transport independent: the caller supplies a socket with send()/close().

const DOMAIN = "prod.ol.epicgames.com";
const MAX_FRAME_BYTES = 64 * 1024;
const ACCOUNT_ID = /^[A-Za-z0-9_\-]{1,40}$/;

export interface XmppSocket {
  send(data: string): void;
  close(): void;
}

interface Presence {
  away: boolean;
  status: string;
}

export interface XmppSession {
  socket: XmppSocket;
  framing: "ws" | "tcp";
  streamId: string;
  authenticated: boolean;
  accountId: string;
  jid: string;
  bareJid: string;
  registered: boolean;
  presence: Presence;
}

type Logger = (message: string) => void;

function makeId(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

function isJson(value: string): boolean {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

function bareOf(jid: string): string {
  const slash = jid.indexOf("/");
  return slash === -1 ? jid : jid.slice(0, slash);
}

export class XmppHub {
  private readonly sessions = new Set<XmppSession>();
  private readonly log: Logger;

  constructor(log: Logger = () => {}) {
    this.log = log;
  }

  get onlineCount(): number {
    let count = 0;
    for (const session of this.sessions) if (session.registered) count++;
    return count;
  }

  createSession(socket: XmppSocket, framing: "ws" | "tcp" = "ws"): XmppSession {
    const session: XmppSession = {
      socket,
      framing,
      streamId: makeId(),
      authenticated: false,
      accountId: "",
      jid: "",
      bareJid: "",
      registered: false,
      presence: { away: false, status: "{}" },
    };
    this.sessions.add(session);
    return session;
  }

  handleClose(session: XmppSession): void {
    if (!this.sessions.delete(session)) return;
    if (session.registered) {
      session.registered = false;
      this.broadcastPresence(session, "{}", false, true);
      this.log("XMPP logged out: " + session.accountId);
    }
  }

  handleMessage(session: XmppSession, raw: string | Uint8Array): void {
    const message = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
    if (message.length > MAX_FRAME_BYTES) return this.fail(session);

    const root = parseXml(message);
    if (!root) return this.fail(session);

    switch (root.name) {
      case "open":
      case "stream:stream":
        return this.onOpen(session);
      case "auth":
        return this.onAuth(session, root);
      case "iq":
        return this.onIq(session, root);
      case "message":
        return this.onMessage(session, root);
      case "presence":
        return this.onPresence(session, root);
      default:
        return;
    }
  }

  // ---- stanza handlers -------------------------------------------------

  private onOpen(session: XmppSession): void {
    if (session.framing === "tcp") return this.onStreamOpen(session);

    session.socket.send(
      build("open", {
        xmlns: "urn:ietf:params:xml:ns:xmpp-framing",
        from: DOMAIN,
        id: session.streamId,
        version: "1.0",
        "xml:lang": "en",
      })
    );

    const features = session.authenticated
      ? build("ver", { xmlns: "urn:xmpp:features:rosterver" }) +
        build("starttls", { xmlns: "urn:ietf:params:xml:ns:xmpp-tls" }) +
        build("bind", { xmlns: "urn:ietf:params:xml:ns:xmpp-bind" }) +
        build("compression", { xmlns: "http://jabber.org/features/compress" }, text("method", "zlib")) +
        build("session", { xmlns: "urn:ietf:params:xml:ns:xmpp-session" })
      : build(
          "mechanisms",
          { xmlns: "urn:ietf:params:xml:ns:xmpp-sasl" },
          text("mechanism", "PLAIN")
        ) +
        build("ver", { xmlns: "urn:xmpp:features:rosterver" }) +
        build("starttls", { xmlns: "urn:ietf:params:xml:ns:xmpp-tls" }) +
        build("compression", { xmlns: "http://jabber.org/features/compress" }, text("method", "zlib")) +
        build("auth", { xmlns: "http://jabber.org/features/iq-auth" });

    session.socket.send(
      build("stream:features", { "xmlns:stream": "http://etherx.jabber.org/streams" }, features)
    );
  }

  // Classic XMPP stream header, sent again each time the client restarts the
  // stream (once before and once after SASL).
  private onStreamOpen(session: XmppSession): void {
    session.socket.send(
      '<?xml version="1.0"?><stream:stream xmlns:stream="http://etherx.jabber.org/streams"' +
        ' xmlns="jabber:client" from="' + DOMAIN + '" id="' + session.streamId +
        '" version="1.0" xml:lang="en">'
    );

    const features = session.authenticated
      ? build("bind", { xmlns: "urn:ietf:params:xml:ns:xmpp-bind" }) +
        build("session", { xmlns: "urn:ietf:params:xml:ns:xmpp-session" })
      : build(
          "mechanisms",
          { xmlns: "urn:ietf:params:xml:ns:xmpp-sasl" },
          text("mechanism", "PLAIN")
        );

    session.socket.send(build("stream:features", {}, features));
  }

  private onAuth(session: XmppSession, root: XmlNode): void {
    if (!root.content) return this.fail(session);

    let decoded = "";
    try {
      decoded = Buffer.from(root.content.trim(), "base64").toString("utf8");
    } catch {
      return this.fail(session);
    }

    // SASL PLAIN: authzid \0 authcid \0 password
    const parts = decoded.split("\u0000");
    if (parts.length !== 3) return this.fail(session);

    const accountId = parts[1];
    if (!ACCOUNT_ID.test(accountId)) return this.fail(session);

    // A second login for the same account replaces the first one instead of
    // being rejected, so a stale connection can never lock a player out.
    for (const other of this.sessions) {
      if (other !== session && other.registered && other.accountId === accountId) {
        this.handleClose(other);
        other.socket.close();
      }
    }

    session.accountId = accountId;
    session.authenticated = true;
    this.log("XMPP login: " + accountId);
    session.socket.send(build("success", { xmlns: "urn:ietf:params:xml:ns:xmpp-sasl" }));
  }

  private onIq(session: XmppSession, root: XmlNode): void {
    const id = root.attrs.id ?? "";

    if (id === "_xmpp_bind1") {
      if (!session.authenticated) return this.fail(session);
      const bind = child(root, "bind");
      const resource = bind ? child(bind, "resource") : undefined;
      if (!resource) return;

      session.jid = session.accountId + "@" + DOMAIN + "/" + resource.content.trim();
      session.bareJid = session.accountId + "@" + DOMAIN;
      session.registered = true;

      session.socket.send(
        build(
          "iq",
          { to: session.jid, id: "_xmpp_bind1", xmlns: "jabber:client", type: "result" },
          build("bind", { xmlns: "urn:ietf:params:xml:ns:xmpp-bind" }, text("jid", session.jid))
        )
      );
      return;
    }

    if (!session.registered) return this.fail(session);

    session.socket.send(
      build("iq", {
        to: session.jid,
        from: DOMAIN,
        id,
        xmlns: "jabber:client",
        type: "result",
      })
    );

    if (id === "_xmpp_session1") this.sendAllPresenceTo(session);
  }

  private onMessage(session: XmppSession, root: XmlNode): void {
    if (!session.registered) return this.fail(session);

    const bodyNode = child(root, "body");
    if (!bodyNode) return;
    const body = bodyNode.content;
    const to = root.attrs.to;

    if (root.attrs.type === "chat") {
      if (!to) return;
      const receiver = this.findByBareJid(bareOf(to));
      if (!receiver || receiver === session) return;
      receiver.socket.send(
        build(
          "message",
          { to: receiver.jid, from: session.jid, xmlns: "jabber:client", type: "chat" },
          text("body", body)
        )
      );
      return;
    }

    if (!isJson(body)) return;
    const payload = JSON.parse(body);
    if (!payload || typeof payload.type !== "string") return;

    if (payload.type.toLowerCase() === "com.epicgames.party.invitation") {
      if (!to) return;
      const receiver = this.findByBareJid(bareOf(to));
      if (!receiver) return;
      receiver.socket.send(
        build(
          "message",
          { from: session.jid, id: root.attrs.id, to: receiver.jid, xmlns: "jabber:client" },
          text("body", body)
        )
      );
      return;
    }

    // Any other party/lobby message is echoed back to the sender. This is what
    // makes lobby updates (such as a changed outfit) show up immediately.
    session.socket.send(
      build(
        "message",
        { from: session.jid, id: root.attrs.id, to: session.jid, xmlns: "jabber:client" },
        text("body", body)
      )
    );
  }

  private onPresence(session: XmppSession, root: XmlNode): void {
    if (!session.registered) return this.fail(session);

    const status = child(root, "status");
    if (!status || !isJson(status.content)) return;

    this.broadcastPresence(session, status.content, child(root, "show") !== undefined, false);
  }

  // ---- presence --------------------------------------------------------

  private presenceStanza(to: string, from: string, presence: Presence, offline: boolean): string {
    const attrs: Record<string, string> = {
      to,
      xmlns: "jabber:client",
      from,
      type: offline ? "unavailable" : "available",
    };
    const inner = (presence.away ? build("show", {}, "away") : "") + text("status", presence.status);
    return build("presence", attrs, inner);
  }

  private broadcastPresence(sender: XmppSession, status: string, away: boolean, offline: boolean): void {
    sender.presence = { away, status };
    for (const target of this.sessions) {
      if (!target.registered) continue;
      target.socket.send(this.presenceStanza(target.jid, sender.jid, sender.presence, offline));
    }
  }

  private sendAllPresenceTo(receiver: XmppSession): void {
    for (const other of this.sessions) {
      if (!other.registered) continue;
      receiver.socket.send(this.presenceStanza(receiver.jid, other.jid, other.presence, false));
    }
  }

  // ---- helpers ---------------------------------------------------------

  private findByBareJid(bareJid: string): XmppSession | undefined {
    for (const session of this.sessions) {
      if (session.registered && session.bareJid === bareJid) return session;
    }
    return undefined;
  }

  private fail(session: XmppSession): void {
    try {
      session.socket.send(
        session.framing === "tcp"
          ? "</stream:stream>"
          : build("close", { xmlns: "urn:ietf:params:xml:ns:xmpp-framing" })
      );
    } catch {
      // socket already gone
    }
    session.socket.close();
  }
}

// ---- hotfix ----------------------------------------------------------------

const BEGIN = "# SMSM-XMPP-BEGIN";
const END = "# SMSM-XMPP-END";

export type XmppTransport = "ws" | "tcp";

// Newer clients (UE 4.19+) connect to XMPP over a WebSocket and take a "ws://"
// address. Older ones (such as Season 1, libjingle based) open a plain TCP
// connection and need a bare host name.
//
// With `tls` (TCP only) the client is told to use STARTTLS and to verify the
// certificate against `host`, which therefore has to be a real domain name.
export function xmppHotfixBlock(
  host: string,
  port: string | number,
  transport: XmppTransport,
  tls = false
): string {
  const address = transport === "ws" ? "ws://" + host : host;
  const useTls = tls && transport === "tcp";
  const ssl = useTls ? "bUseSSL=true" : "bUseSSL=false";
  const domain = useTls ? ['Domain="' + host + '"'] : [];
  const lines = [
    BEGIN,
    "[OnlineSubsystemMcp.Xmpp]",
    ssl,
    "bUsePlainTextAuth=true",
    ...domain,
    'ServerAddr="' + address + '"',
    "ServerPort=" + port,
    "",
    "[OnlineSubsystemMcp.Xmpp Prod]",
    ssl,
    "bUsePlainTextAuth=true",
    ...domain,
    'ServerAddr="' + address + '"',
    "ServerPort=" + port,
    "",
    "[OnlineSubsystemMcp]",
    "bUsePartySystemV2=false",
    "bEnableXmppPresence=true",
    "bEnableXmppChat=true",
    "",
    "[OnlineSubsystemMcp.OnlinePartySystemMcpAdapter]",
    "bUsePartySystemV2=false",
  ];
  if (transport === "ws") lines.push("", "[XMPP]", "bEnableWebsockets=true");
  else if (useTls) lines.push("", "[XMPP]", "bEnableWebsockets=false");
  lines.push(END, "");
  return lines.join("\n");
}

// Returns `content` with the SMSM XMPP block replaced (or appended).
export function applyXmppBlock(content: string, block: string): string {
  const pattern = new RegExp("\\r?\\n?" + BEGIN + "[\\s\\S]*?" + END + "\\r?\\n?", "g");
  return content.replace(pattern, "\n").replace(/\s*$/, "\n\n") + block;
}

// Points the game's XMPP client at this server. The client reads these values
// from the DefaultEngine.ini hotfix, so they are written into the served file.
// Idempotent: any previous block is replaced.
export function ensureXmppHotfix(
  host: string,
  port: string | number,
  file?: string,
  transport: XmppTransport = "ws"
): boolean {
  const target = file ?? path.join(__dirname, "../../../static/hotfixes/DefaultEngine.ini");

  let current = "";
  try {
    current = fs.readFileSync(target, "utf8");
  } catch {
    return false;
  }

  const next = applyXmppBlock(current, xmppHotfixBlock(host, port, transport));
  if (next === current) return false;

  fs.writeFileSync(target, next, "utf8");
  return true;
}
