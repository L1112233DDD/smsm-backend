import { StreamSplitter } from "./stanza";
import type { XmppHub, XmppSession } from "./xmpp";

// Plain-TCP transport for the XMPP hub. Older Fortnite clients (for example
// Season 1) do not use WebSockets; they open a raw socket and stream XML.

export interface TcpSocketLike {
  write(data: string): unknown;
  end(): unknown;
}

// Per-connection glue between a TCP socket and the hub. Independent of Bun so
// it can be unit tested.
export class XmppTcpConnection {
  private readonly hub: XmppHub;
  private readonly session: XmppSession;
  private readonly splitter = new StreamSplitter();
  private readonly decoder = new TextDecoder("utf-8");
  private closed = false;

  constructor(hub: XmppHub, socket: TcpSocketLike) {
    this.hub = hub;
    this.session = hub.createSession(
      {
        send: (data) => {
          if (!this.closed) socket.write(data);
        },
        close: () => {
          if (!this.closed) {
            this.closed = true;
            socket.end();
          }
        },
      },
      "tcp"
    );
  }

  onData(chunk: string | Uint8Array): void {
    if (this.closed) return;
    const text = typeof chunk === "string" ? chunk : this.decoder.decode(chunk, { stream: true });

    let events;
    try {
      events = this.splitter.push(text);
    } catch {
      this.session.socket.close();
      return;
    }

    for (const event of events) {
      if (this.closed) return;
      if (event.kind === "close") {
        this.session.socket.send("</stream:stream>");
        this.session.socket.close();
        return;
      }
      this.hub.handleMessage(this.session, event.raw);
    }
  }

  onClose(): void {
    this.closed = true;
    this.hub.handleClose(this.session);
  }
}

export function startXmppTcpServer(hub: XmppHub, port: number, log: (message: string) => void = () => {}) {
  const connections = new WeakMap<object, XmppTcpConnection>();

  const server = Bun.listen({
    hostname: "0.0.0.0",
    port,
    socket: {
      open(socket) {
        connections.set(socket, new XmppTcpConnection(hub, socket as unknown as TcpSocketLike));
      },
      data(socket, data) {
        connections.get(socket)?.onData(data);
      },
      close(socket) {
        connections.get(socket)?.onClose();
        connections.delete(socket);
      },
      error(socket, error) {
        log("XMPP TCP error: " + error);
        connections.get(socket)?.onClose();
        connections.delete(socket);
      },
    },
  });

  log("XMPP TCP listening on port " + port);
  return server;
}
