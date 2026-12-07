// STARTTLS front for the SMSM XMPP server.
//
// Fortnite Season 1 (UE 4.16, libjingle) speaks XMPP over raw TCP and upgrades
// the connection with STARTTLS. It only trusts the CA list baked into its 2017
// .pak files, so the certificate must come from a CA such as ZeroSSL or Sectigo.
//
// This proxy answers the pre-TLS part of the stream itself, performs the TLS
// handshake, and then pipes the decrypted bytes to the plain XMPP listener of
// the backend. The backend therefore sees an ordinary plain stream.
//
// Environment:
//   LISTEN_PORT   public port                         (default 5222)
//   BACKEND_HOST  plain XMPP listener host            (default 127.0.0.1)
//   BACKEND_PORT  plain XMPP listener port            (default 5223)
//   TLS_CERT      path to the full-chain PEM          (default /certs/fullchain.pem)
//   TLS_KEY       path to the RSA private key PEM     (default /certs/privkey.pem)
//   XMPP_DOMAIN   stream "from" attribute             (default prod.ol.epicgames.com)

import fs from "node:fs";
import net from "node:net";
import tls from "node:tls";

const LISTEN_PORT = Number(process.env.LISTEN_PORT || 5222);
const BACKEND_HOST = process.env.BACKEND_HOST || "127.0.0.1";
const BACKEND_PORT = Number(process.env.BACKEND_PORT || 5223);
const CERT = process.env.TLS_CERT || "/certs/fullchain.pem";
const KEY = process.env.TLS_KEY || "/certs/privkey.pem";
const DOMAIN = process.env.XMPP_DOMAIN || "prod.ol.epicgames.com";
const MAX_PRE_TLS_BYTES = 8192;
const PRE_TLS_TIMEOUT_MS = 15000;

const log = (m) => console.log(new Date().toISOString() + " " + m);

function loadContext() {
  return tls.createSecureContext({
    cert: fs.readFileSync(CERT),
    key: fs.readFileSync(KEY),
    // The 2017 client negotiates old protocol versions and ciphers.
    minVersion: "TLSv1",
    ciphers: "ALL:@SECLEVEL=0",
  });
}

let context = loadContext();
// Pick up renewed certificates without a restart.
fs.watchFile(CERT, { interval: 60000 }, () => {
  try {
    context = loadContext();
    log("certificate reloaded");
  } catch (error) {
    log("certificate reload failed: " + error.message);
  }
});

const HEADER =
  '<?xml version="1.0"?><stream:stream xmlns:stream="http://etherx.jabber.org/streams"' +
  ' xmlns="jabber:client" from="' + DOMAIN + '" id="__ID__" version="1.0" xml:lang="en">';
const FEATURES =
  '<stream:features><starttls xmlns="urn:ietf:params:xml:ns:xmpp-tls"><required/></starttls></stream:features>';

function bridge(secure, remote) {
  const backend = net.connect(BACKEND_PORT, BACKEND_HOST);
  backend.setNoDelay(true);
  let pendingFromClient = [];
  let backendReady = false;

  backend.on("connect", () => {
    backendReady = true;
    for (const chunk of pendingFromClient) backend.write(chunk);
    pendingFromClient = [];
  });
  secure.on("data", (chunk) => {
    if (backendReady) backend.write(chunk);
    else pendingFromClient.push(chunk);
  });
  backend.on("data", (chunk) => secure.write(chunk));

  const end = () => {
    secure.destroy();
    backend.destroy();
  };
  secure.on("error", end);
  secure.on("close", end);
  backend.on("error", (error) => {
    log("backend error for " + remote + ": " + error.message);
    end();
  });
  backend.on("close", end);
}

function wrapTls(socket, remote) {
  const secure = new tls.TLSSocket(socket, { isServer: true, secureContext: context });
  secure.once("secure", () => log("TLS handshake ok " + remote + " " + secure.getProtocol()));
  secure.on("tlsClientError", (error) => log("TLS error " + remote + ": " + error.message));
  secure.on("error", (error) => log("TLS socket error " + remote + ": " + error.message));
  bridge(secure, remote);
}

const server = net.createServer((socket) => {
  const remote = socket.remoteAddress + ":" + socket.remotePort;
  let buffer = "";
  let headerSent = false;
  let upgraded = false;
  let first = true;

  socket.setNoDelay(true);
  socket.setTimeout(PRE_TLS_TIMEOUT_MS, () => socket.destroy());
  socket.on("error", () => socket.destroy());

  const onData = (chunk) => {
    if (upgraded) return;

    // Clients that start TLS immediately (first byte 0x16) skip STARTTLS.
    if (first) {
      first = false;
      if (chunk[0] === 0x16) {
        upgraded = true;
        socket.removeListener("data", onData);
        socket.setTimeout(0);
        socket.unshift(chunk);
        return wrapTls(socket, remote);
      }
    }

    buffer += chunk.toString("utf8");
    if (buffer.length > MAX_PRE_TLS_BYTES) return socket.destroy();

    if (!headerSent && /<stream:stream[^>]*>/.test(buffer)) {
      headerSent = true;
      buffer = buffer.replace(/^[\s\S]*?<stream:stream[^>]*>/, "");
      socket.write(HEADER.replace("__ID__", crypto.randomUUID().replace(/-/g, "")) + FEATURES);
    }

    if (headerSent && /<starttls[\s>/]/.test(buffer)) {
      upgraded = true;
      socket.removeListener("data", onData);
      socket.setTimeout(0);
      socket.write('<proceed xmlns="urn:ietf:params:xml:ns:xmpp-tls"/>');
      log("STARTTLS " + remote);
      wrapTls(socket, remote);
    }
  };

  socket.on("data", onData);
});

server.on("error", (error) => {
  log("server error: " + error.message);
  process.exit(1);
});
server.listen(LISTEN_PORT, "0.0.0.0", () =>
  log("XMPP STARTTLS proxy on :" + LISTEN_PORT + " -> " + BACKEND_HOST + ":" + BACKEND_PORT)
);
