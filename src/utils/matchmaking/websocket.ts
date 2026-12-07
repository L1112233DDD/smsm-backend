import { setStatusMessage } from "../../index";
import { getConfiguredMatchmakerPort, xmppDefaultHost } from "./config";
import { loadEnvConfig } from "../../config/env";
import { atlasDataPath } from "../../config/paths";
import logger from "../logger/logger";
import { ensureXmppHotfix, XmppHub, type XmppSession } from "../xmpp/xmpp";
import { startXmppTcpServer } from "../xmpp/tcp";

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
// client asks for ("xmpp" for chat). Season 1-4 clients use the TCP listener.
const xmppHub = new XmppHub((message) => setStatusMessage(`[XMPP] ${message}`));

export function startMatchmakingWebSocket(port: number = getConfiguredMatchmakerPort()) {
  const env = loadEnvConfig();

  try {
    const hotfix = atlasDataPath("static", "hotfixes", "DefaultEngine.ini");
    if (ensureXmppHotfix(xmppDefaultHost(), port, hotfix)) {
      setStatusMessage(`[XMPP] Hotfix points to ws://${xmppDefaultHost()}:${port}`);
    }
  } catch (error) {
    logger.error(`[XMPP] Could not write the XMPP hotfix: ${error}`);
  }

  try {
    startXmppTcpServer(xmppHub, env.xmppPort, (message) => setStatusMessage(`[XMPP] ${message}`));
  } catch (error) {
    logger.error(`[XMPP] Could not start the TCP listener: ${error}`);
  }

  return Bun.serve<SocketData>({
    port,
    fetch(req, server) {
      const requested = (req.headers.get("sec-websocket-protocol") || "")
        .toLowerCase()
        .split(",")
        .map((entry) => entry.trim());
      const isXmpp = requested.includes("xmpp");

      // Bun echoes the requested subprotocol itself; adding the header again
      // sends it twice and strict clients reject the handshake.
      const success = server.upgrade(req, {
        data: isXmpp ? { kind: "xmpp" } : { kind: "matchmaker" },
      });
      if (success) {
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

        setStatusMessage(`[MATCHMAKING] Connected`);
        
        // Generate IDs
        const ticketId = crypto.randomUUID().replace(/-/gi, "").toUpperCase();
        const sessionId = crypto.randomUUID().replace(/-/gi, "").toUpperCase();
        const matchId = sessionId;
        
        // Voltronite's matchmaking sequence
        const events = [
          { 
            delay: 200, 
            name: "StatusUpdate", 
            payload: { state: "Connecting" } 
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
            payload: { matchId, sessionId, joinDelaySec: 0 },
          },
        ];

        events.forEach(({ delay, name, payload }) => {
          setTimeout(() => {
            if (ws.readyState === 1) { // 1 = OPEN
              ws.send(JSON.stringify({ name, payload }));
              setStatusMessage(`[MATCHMAKING] ${payload.state || name}`);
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
          setStatusMessage(`[MATCHMAKING] Message received`);
        } catch (error) {
          console.error(`[Matchmaking] Error processing message: ${error}`);
        }
      },
      close(ws) {
        if (ws.data.kind === "xmpp") {
          if (ws.data.session) xmppHub.handleClose(ws.data.session);
          return;
        }
        setStatusMessage(`[MATCHMAKING] Disconnected`);
      },
      error(ws, error) {
        logger.error(`[WebSocket:${ws.data.kind}] error: ${error}`);
      },
    },
  });
}
