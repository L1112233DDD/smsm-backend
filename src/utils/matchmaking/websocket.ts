import { setStatusMessage } from "../../index";
import { ensureXmppHotfix, XmppHub, type XmppSession } from "../xmpp/xmpp";
import { startXmppTcpServer } from "../xmpp/tcp";
import { loadConfig } from "../../config/env";

interface MatchmakingPayload {
  region?: string;
  playlist?: string;
  type?: string;
  key?: string;
  bucket?: string;
  version?: string;
}

type SocketData =
  | { kind: "matchmaker" }
  | { kind: "xmpp"; session?: XmppSession };

// One shared hub: XMPP (chat, presence, party) and the matchmaking queue are
// served from the same WebSocket port and told apart by the subprotocol the
// client asks for ("xmpp" for chat).
const xmppHub = new XmppHub((message) =>
  setStatusMessage(`\x1b[35m[XMPP]\x1b[0m ${message}`)
);

export function startMatchmakingWebSocket(port: number = 5555) {
  const publicHost = process.env.PUBLIC_HOST || "127.0.0.1";
  try {
    if (ensureXmppHotfix(publicHost, port)) {
      setStatusMessage(`\x1b[35m[XMPP]\x1b[0m Hotfix points to ws://${publicHost}:${port}`);
    }
  } catch (error) {
    console.error(`[XMPP] Could not write the XMPP hotfix: ${error}`);
  }

  // Older clients (Season 1 and similar) speak XMPP over plain TCP.
  try {
    startXmppTcpServer(xmppHub, loadConfig(process.env).xmppPort, (message) =>
      setStatusMessage(`\x1b[35m[XMPP]\x1b[0m ${message}`)
    );
  } catch (error) {
    console.error(`[XMPP] Could not start the TCP listener: ${error}`);
  }

  return Bun.serve<SocketData>({
    port,
    fetch(req, server) {
      const requested = (req.headers.get("sec-websocket-protocol") || "")
        .toLowerCase()
        .split(",")
        .map((entry) => entry.trim());
      const isXmpp = requested.includes("xmpp");

      const upgraded = server.upgrade(req, {
        data: isXmpp ? { kind: "xmpp" } : { kind: "matchmaker" },
        headers: isXmpp ? { "Sec-WebSocket-Protocol": "xmpp" } : undefined,
      });
      if (upgraded) {
        return undefined;
      }
      return new Response("WebSocket upgrade failed", { status: 500 });
    },
    websocket: {
      maxPayloadLength: 64 * 1024,
      open(ws) {
        if (ws.data.kind === "xmpp") {
          ws.data.session = xmppHub.createSession({
            send: (data) => {
              ws.send(data);
            },
            close: () => ws.close(),
          });
          return;
        }

        setStatusMessage(`\x1b[33m[MATCHMAKING]\x1b[0m Connected`);

        // Generate IDs
        const ticketId = crypto.randomUUID().replace(/-/gi, "").toUpperCase();
        const matchId = crypto.randomUUID().replace(/-/gi, "").toUpperCase();
        const sessionId = crypto.randomUUID().replace(/-/gi, "").toUpperCase();

        // Voltronite's matchmaking sequence
        const events = [
          {
            delay: 200,
            name: "StatusUpdate",
            payload: { state: "Connecting" },
          },
          {
            delay: 1000,
            name: "StatusUpdate",
            payload: { totalPlayers: 1, connectedPlayers: 1, state: "Waiting" },
          },
          {
            delay: 2000,
            name: "StatusUpdate",
            payload: {
              ticketId,
              queuedPlayers: 0,
              estimatedWaitSec: 0,
              status: {},
              state: "Queued",
            },
          },
          {
            delay: 6000,
            name: "StatusUpdate",
            payload: { matchId, state: "SessionAssignment" },
          },
          {
            delay: 8000,
            name: "Play",
            payload: { matchId, sessionId, joinDelaySec: 1 },
          },
        ];

        events.forEach(({ delay, name, payload }) => {
          setTimeout(() => {
            if (ws.readyState === 1) { // 1 = OPEN
              ws.send(JSON.stringify({ name, payload }));
              setStatusMessage(`\x1b[33m[MATCHMAKING]\x1b[0m ${(payload as any).state || name}`);
            }
          }, delay);
        });
      },
      message(ws, message) {
        if (ws.data.kind === "xmpp") {
          if (ws.data.session) xmppHub.handleMessage(ws.data.session, message);
          return;
        }

        try {
          const payload = JSON.parse(message as string);
          setStatusMessage(`\x1b[33m[MATCHMAKING]\x1b[0m Message received`);
        } catch (error) {
          console.error(`[Matchmaking] Error processing message: ${error}`);
        }
      },
      close(ws) {
        if (ws.data.kind === "xmpp") {
          if (ws.data.session) xmppHub.handleClose(ws.data.session);
          return;
        }
        setStatusMessage(`\x1b[33m[MATCHMAKING]\x1b[0m Disconnected`);
      },
      error(ws, error) {
        console.error(`[WebSocket:${ws.data.kind}] error: ${error}`);
      },
    },
  });
}
