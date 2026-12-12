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

Open the `android` directory in Android Studio to install or build the app. Native SFTP, Android Wi-Fi inspection, background transfers, and native BLE/NFC integrations are Android-specific; browser availability for BLE, NFC, file saving, and local network access varies by browser and permissions.

## Transfer modes and data flow

| Mode | Transfer path | Server role |
| --- | --- | --- |
| Direct SFTP | Android uses SSH/SFTP to connect to a configured endpoint, or exposes an SFTP server on the Android device. | Not required for the native direct-SFTP path. |
| Paired session | The browser encrypts chunks before sending them to the session API; the recipient downloads and decrypts them. | Stores ciphertext temporarily under the operating system temp directory and holds session metadata in memory. |
| Global Web Link / Vela Drop | File data travels over a WebRTC data channel when a peer connection can be established. | Holds in-memory share/presence metadata and relays WebRTC signaling; it is not the file-data relay for this mode. |

WebRTC direct sharing uses Google STUN services for connection negotiation. The optional **Direct IP** diagnostic also uses Google STUN and ipify to discover public IP addresses, but those diagnostic lookups are opt-in. The app can still use STUN for WebRTC transfers independently of that diagnostic preference. Serverless WebRTC links embed connection metadata in the link and still require the sender to remain online.

## Server configuration

- `PORT`: HTTP and WebSocket listen port (default `3000`).
- `NODE_ENV=production`: serve the Vite build from `dist/` instead of starting the Vite middleware.
- `VITE_API_BASE_URL`: optional build-time default API/signaling server URL for the client.
- `VITE_PUBLIC_RECEIVER_URL`: optional build-time default URL used when constructing public receiver links.
- `VELA_ALLOW_ALL_CORS=true`: explicitly allows any requesting origin for CORS. Avoid enabling this on a public server unless that behavior is intended.

The server's paired-session and signaled-share registries are process-local and are not persisted. A server restart invalidates those sessions and makes signaled links unavailable for new connections; an already-established direct WebRTC connection may continue. Serverless WebRTC links do not depend on the share registry, but their sender must remain online. Paired-session ciphertext is temporary and stale chunk directories are pruned after the session TTL. The service is designed as a single-process coordinator; it is not a horizontally scaled/persistent signaling service.

Browser Wi-Fi profile detection is an estimate based on available browser network hints; it does not verify the actual Wi-Fi standard. Android can report native link details when the required permissions and platform support are available.

## Privacy and security notes

- Session transfer chunks are encrypted on the client before being written to relay storage.
- Global Web Link file data is sent directly over WebRTC; signaling and share metadata pass through the configured server.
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
