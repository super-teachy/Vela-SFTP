# Vela SFTP

Vela SFTP is a React/Vite file-transfer app with an Android Capacitor client. It supports native SFTP, encrypted relay-backed sessions, and direct WebRTC sharing. The README calls the project an app for "p2p on Gemini"; no Gemini integration is present in the application source.

## Requirements

- Node.js supported by the installed Vite 8 release
- npm
- Android Studio and an Android SDK for building/running the native Android app

## Run locally

```powershell
npm install
npm run dev
```

The development server serves the Vite app and API/WebSocket endpoints on port `3000` by default. Set `PORT` to change it. `npm run lint` performs TypeScript checking, `npm test` runs focused unit tests, and `npm run build` creates the production web app in `dist/`.

For Android, build the web assets first, then sync/build the Capacitor project:

```powershell
npm run build
npx cap sync android
```

Open the `android` directory in Android Studio to install or build the app. Native SFTP, Android Wi-Fi inspection, background transfers, and native BLE/NFC integrations are Android-specific. The web app supports user-initiated Bluetooth LE discovery in compatible browsers over HTTPS; NFC is native-Android only.

### Windows desktop app

The Electron desktop app starts its own local Vela API/WebSocket service and opens the existing interface in a secure desktop window. It also provides a Bluetooth device chooser for user-initiated scans.

```powershell
npm install
npm run desktop:dev
```

To create a Windows installer, run `npm run desktop:dist`. The installer is written to `release/`. Before distributing it, test installation, Windows Firewall prompts, Bluetooth permissions, and transfers between two real PCs on the same trusted network.

On the desktop app's Nearby screen, **Copy Network URL** copies this PC's LAN address so another Vela client can connect to it. Windows Firewall must allow Vela on trusted private networks.

### Discover devices on the same local network

Run the Vela server on a device connected to the LAN, then open Vela SFTP on each device using that server's LAN address (for example, `http://192.168.1.20:3000`). The server listens on all network interfaces, and clients using the same server announce their presence for automatic local discovery. Allow the server port through the host firewall and keep devices on a trusted network. GitHub Pages is static HTTPS hosting and cannot directly browse arbitrary LAN devices; serve the app from the local Vela server for reliable LAN discovery.

Web Bluetooth scanning requires a user gesture and a secure browser context. The browser only offers nearby devices advertising Vela's BLE service; it does not continuously scan in the background.

## Transfer modes and data flow

| Mode | Transfer path | Server role |
| --- | --- | --- |
| Direct SFTP | Android uses SSH/SFTP to connect to a configured endpoint, or exposes an SFTP server on the Android device. | Not required for the native direct-SFTP path. |
| Paired session | The browser encrypts chunks before sending them to the session API; the recipient downloads and decrypts them. | Stores ciphertext temporarily under the operating system temp directory and holds session metadata in memory. |
| Global Web Link / Vela Drop | File data travels over a WebRTC data channel when a peer connection can be established. | Holds in-memory share/presence metadata and relays WebRTC signaling; it is not the file-data relay for this mode. |

WebRTC direct sharing uses Google STUN services for connection negotiation. An optional TURN server can be configured locally in Settings for networks that block direct connectivity. New global links use a short share ID and a separately shared 4–12 character password/PIN; the share key is wrapped locally with PBKDF2 and is not included in the URL. Signaling messages are exchanged through the configured Vela server and expire after 30 minutes of inactivity. The optional **Direct IP** diagnostic also uses Google STUN and ipify to discover public IP addresses, but those diagnostic lookups are opt-in.

## Server configuration

- `PORT`: HTTP and WebSocket listen port (default `3000`).
- `NODE_ENV=production`: serve the Vite build from `dist/` instead of starting the Vite middleware.
- `npm start`: run the backend and serve the production build; build first with `npm run build`.
- Deploy on Node.js `22.12.0` or newer, set `NODE_ENV=production`, and terminate HTTPS at a trusted reverse proxy that supports WebSocket upgrades.
- `VITE_API_BASE_URL`: optional build-time default API/signaling server URL for the client.
- `VITE_PUBLIC_RECEIVER_URL`: optional build-time default URL used when constructing public receiver links.
- `VITE_API_BASE_URL`: configure this to a publicly reachable Vela server for GitHub Pages and Android builds; it hosts the share metadata and short-lived HTTP/WebSocket signaling rooms.
- `VELA_MAX_RELAY_STORAGE_BYTES`: maximum aggregate temporary storage reserved for paired-session transfers (default `21474836480`, 20 GiB).
- `VELA_ALLOW_ALL_CORS=true`: explicitly allows any requesting origin for CORS. Avoid enabling this on a public server unless that behavior is intended.

The server's paired-session and signaled-share registries are process-local and are not persisted. A server restart invalidates those sessions and makes signaled links unavailable for new connections; an already-established direct WebRTC connection may continue. Paired-session ciphertext is temporary, bounded by `VELA_MAX_RELAY_STORAGE_BYTES`, and orphaned chunk directories are removed at startup; active sessions are pruned after the session TTL. The service is designed as a single-process coordinator; it is not a horizontally scaled/persistent signaling service. GitHub Pages is static hosting and does not provide API/signaling endpoints by itself, so configure a Vela server URL to create new global links from the hosted web app or Android.

Use `/api/health` for deployment health checks. The current backend is a single-process service with in-memory discovery/session/share state and temporary chunk files; deploy one instance with writable temporary storage and do not scale horizontally without adding shared state and storage.

Browser Wi-Fi profile detection is an estimate based on available browser network hints; it does not verify the actual Wi-Fi standard. Android can report native link details when the required permissions and platform support are available.

## Privacy and security notes

- Session transfer chunks are encrypted on the client before being written to relay storage.
- Global Web Link file data is sent directly over WebRTC; signaling and share metadata pass through the configured server.
- Keep TURN credentials private; they are stored only in local browser/device storage and are not uploaded to the Vela server.
- Public IP diagnostics make external requests to Google STUN and ipify only after the user enables the lookup.
- Do not share SFTP credentials or bearer tokens in public links or support logs.
- Use HTTPS/WSS for a remotely reachable production server. The development server's plain HTTP mode is intended for local development.

## Available scripts

- `npm run dev`: start the development server.
- `npm run build`: build the production frontend.
- `npm run preview`: preview the built frontend with Vite.
- `npm run lint`: run TypeScript checking.
- `npm test`: run the focused Node test suite through `tsx`.
- `npm run deploy`: publish `dist/` to GitHub Pages.
