<img width="1920" height="1080" alt="ATLAS Backend Banner Transparent" src="https://github.com/user-attachments/assets/23883b15-d35d-427b-93ac-d50e3aa2ea72" />

## Credits

- [andr1ww](https://github.com/andr1ww) ATLAS is a fork of [Nexa](https://github.com/andr1ww/Nexa)
- [Ralzify](https://github.com/Ralzify) ATLAS uses the CurveTable and Straight Bloom code from [FortBackend](https://github.com/Ralzify/FortBackend)
- [Lawin](https://github.com/Lawin0129) For some references and code

## ATLAS

ATLAS is a Fortnite backend for all versions of fortnite designed for trickshotters!
This backend has features such as the following:

### 1. CurveTables
- CurveTable Toggle
- CurveTable Editor
- CurveTable Importer/Presets (if .ini files added to exports, DefaultGame folder)

### 2. Straight Bloom
- Toggle Straight Bloom (Straight Sniper Bullets)

### 3. Importing/Exporting Data
- Bulk Importing/Exporting Client Settings, Profiles, CurveTables, Straight Bloom

### 4. Other Features
- Arena Playlist/Points (22.40 and under)
- Arena Points Saving (Unfinished)
- Arena Point Leaderboard with all Profiles
- Game Configuration (Rufus/Water Stage Editor/Water Storm Toggle)
- Custom Cosmetic Profiles (Reboot x Retrac, Stellar, Tozo)

If you want to contribute just fork this repository and make a pull request!

> [!TIP]
> Join the discord server for support and resources like this! https://discord.gg/G9MAF77V7R
### Feel free to give any suggestions on how to improve ATLAS!
> [!WARNING]
> We do not accept any liability for the misuse of this program. Epic Games strictly prohibits the presence of cosmetics not bought from the game's official item shop on private servers, as it breaches the End User License Agreement (EULA).

## Quick Start (Windows)

### First Time Setup

1. **Run the setup script** (This will install Bun if needed and install dependencies):
   ```bat
   install_packages.bat
   ```

2. **Start ATLAS**:
   ```bat
   start.bat
   ```

That's it! The setup script will guide you through installing Bun if you don't have it already.

### Manual Setup

If you prefer to install manually:

1. **Install Bun** from [bun.sh](https://bun.sh/docs/installation)

2. **Install dependencies**:
   ```bash
   bun install
   ```

3. **Run ATLAS**:
   ```bash
   bun run src/index.ts
   ```

### How To Connect To Someone Else's ATLAS Server

1. **Install** [Reboot Launcher](https://github.com/Auties00/Reboot-Launcher/releases/latest)

2. **Head over to the Backend tab.**
- Change the type to :
   ```bash
   Remote
   ```
- Enter your Friend's [Radmin VPN](https://www.radmin-vpn.com/) IP in the **Host** box.
- Change the port to **3551** (if they haven't manually changed the port)

3. **Test it by pressing** ***Start Backend***.
- If it replies **"The backend was started correctly"**, then it worked! You're free to launch Fortnite.
- If it replies **"Cannot ping the remote backend"**, then it didn't work; You either have the wrong IP or port.

## To-Do List
- Arena for Latest Versions
- Fix applying MCP for Latest Versions


## Running as a service (Docker / VPS)

With no terminal attached (Docker, systemd) the backend runs **headless**: no menu, no banner,
no upstream "new version" gate, plain log lines. Force it anywhere with `SMSM_HEADLESS=true`.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 3551 | HTTP API |
| `MATCHMAKING_PORT` | 5555 | WebSocket matchmaking / XMPP-over-WebSocket |
| `XMPP_PORT` | 5222 | Plain-TCP XMPP (Season 1-4) |
| `PUBLIC_HOST` | 127.0.0.1 | Host written into the XMPP hotfix |
| `SMSM_HEADLESS` | auto | Disable menu/banner/update gate |
| `SMSM_SKIP_UPDATE_CHECK` | auto (on when headless) | Never block startup on upstream version |
| `LOG_LEVEL` | info | `debug`, `info`, `warn`, `error`, `silent` |
| `LOG_FORMAT` | pretty | `pretty` or `json` (one line per record, for log shipping) |

Invalid values stop startup with a single message listing every problem. See `.env.example`.

- **Health:** `GET /healthz` (process up, version, uptime) and `GET /readyz` (data directories present, 503 if not).
- **Shutdown:** `SIGTERM`/`SIGINT` stop the listeners cleanly; unhandled errors are logged instead of silently lost.
- **Docker:** `docker build -t smsm-backend .` (image has a built-in healthcheck on `/readyz`).
- **Tests:** `npm test` (Node 24+, no dependencies). CI runs them plus a boot smoke test on every push.

## SMSM changes (fork)

This fork of [ATLAS-Backend](https://github.com/cipherfps/ATLAS-Backend) adds:

- **XMPP server** (`src/utils/xmpp/`): chat, presence and party messages, so lobby updates
  such as a changed outfit show up immediately. It shares the matchmaking WebSocket port
  (`WS_PORT`, default `5555`); the client's `xmpp` subprotocol selects chat, anything else
  is matchmaking.
- **Automatic hotfix**: on start the backend writes its public address into
  `static/hotfixes/DefaultEngine.ini` (between `# SMSM-XMPP-BEGIN` / `# SMSM-XMPP-END`),
  which is how the game learns where chat lives. Set `PUBLIC_HOST` to the address players
  use; it defaults to `127.0.0.1` for local play.
- **Welcome notice**: the login notice shows `WELCOME_TITLE` / `WELCOME_BODY`
  (defaults to an SMSM greeting).

### Tests

```bash
node tests/xmpp.test.mjs   # Node 22.6+, no install needed
```

Original ATLAS-Backend credits are kept above. This fork is not affiliated with Epic Games.
### Season 1 chat over TLS (STARTTLS)

Season 1 clients only accept a TLS certificate from a CA listed in their 2017 `.pak`
(ZeroSSL, Sectigo, DigiCert, GlobalSign... but not Let's Encrypt) and verify it against a
real domain name. `tools/xmpp-tls-proxy.mjs` answers STARTTLS on the public port and pipes
the decrypted stream to the backend's plain XMPP listener.

Backend env: `XMPP_TLS=true`, `XMPP_HOST=<your domain>`, `XMPP_PUBLIC_PORT=5222`,
`XMPP_PORT=5223` (plain listener, keep it on localhost). Proxy env: `LISTEN_PORT`,
`BACKEND_HOST`, `BACKEND_PORT`, `TLS_CERT` (full chain), `TLS_KEY` (RSA key).
