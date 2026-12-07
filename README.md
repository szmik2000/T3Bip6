# T3Bip6

Read and reply to your **T3 Code** sessions from an **Amazfit Bip 6** (Zepp OS 4).

```
 Watch (Zepp OS app) ──BLE──▶ Phone (Zepp app side service) ──HTTP──▶ PC bridge ──MCP──▶ T3 Code
   thread list, text,          relays requests, downloads            renders media,      threads,
   voice/typed replies,        rendered PNGs, converts them          talks to T3          messages
   image/HTML/video viewer     and sends them to the watch
```

A watch app can't reach the internet itself. It talks over Bluetooth to its
*side service*, which runs inside the Zepp phone app and can make HTTP requests.
The side service calls a small **bridge** on your PC, and the bridge talks to the
running T3 Code server through T3's own MCP endpoint, the same interface the
`t3 thread` CLI uses.

## What it does

- **Thread list**: your latest T3 threads across all projects, colour-coded:
  blue = running, orange = needs you, green = done, red = failed.
  The list refreshes every 15 s.
- **Thread view**: newest messages first, with markdown converted to plain text.
  It refreshes every 4 s while the agent is working.
- **Reply** by **voice** (system dictation), **typing** (system keyboard), or **Quick replies**
  ("Continue", "Yes, go ahead", "Run the tests…").
- **Answer agent questions**: when a thread is waiting on a multiple-choice question, the
  options appear as buttons. Permission approvals still need T3 itself.
- **Media**: any image, HTML file, video or web link that a message mentions gets a button.
  The bridge renders it on the PC (headless Chrome for HTML, ffmpeg for video frames, sharp
  for images) into 390×450 pages and sends them to the watch.
  - image / HTML: tap the right side for the next page, the left side for the previous one
  - video: frames play as a slideshow, and a tap pauses it

## 1. Bridge (PC)

Requirements: Node 20+, T3 Code running, Chrome or Edge, and `ffmpeg` on PATH (only for video).

```powershell
cd C:\git\T3Bip6\bridge
npm install
npm run login     # one-time sign-in to T3 (repeat every ~30 days; the bridge also renews itself)
npm start         # prints the LAN address and the API key
```

`npm run login` mints a one-time pairing code with the local `t3` CLI and runs T3's OAuth
flow with it, so you don't need a browser. The token and settings are saved in `bridge/.data/`,
which git ignores:

- `config.json`: `apiKey`, `port` (8787), `chromePath`, `ffmpeg`, `mediaRoots`
  (optional allow-list of folders whose files may be rendered)
- `t3-token.json`: the T3 MCP session token (30 days)

`npm run smoke` lists threads and prints the newest one, which checks the T3 side of things.

Windows may ask to allow Node through the firewall the first time. Allow it on **Private** networks.

### Reaching the bridge from the phone

| Where you are | Bridge URL to use |
|---|---|
| Same Wi-Fi as the PC | `http://<PC LAN IP>:8787`, as printed by `npm start` |
| Anywhere | Tailscale on PC and phone: `http://<PC tailscale IP>:8787` (`tailscale ip -4`) |
| Anywhere, HTTPS | `tailscale serve --bg 8787` or `cloudflared tunnel --url http://localhost:8787` |

The API key protects every endpoint. Only expose the bridge over HTTPS or a private network.
The bridge can message any thread you have.

## 2. Watch app

```powershell
cd C:\git\T3Bip6\watch
npm install
zeus preview      # pick "Amazfit Bip 6", then scan the QR in Zepp → Developer Mode → Scan
```

Then, in the **Zepp app** on your phone, open your watch's page, go to **App settings → T3 Chat**,
and enter the **Bridge URL** and **API key**.

On the watch, open **T3 Chat** from the app list.

## Bridge API

All routes need the `x-api-key` header (or `?key=`).

| Method | Path | |
|---|---|---|
| GET | `/api/health` | bridge + T3 status |
| GET | `/api/threads?limit=20` | thread summaries |
| GET | `/api/threads/:id?limit=6` | `{thread, messages[], questions[]}` |
| POST | `/api/threads/:id/messages` | `{text, mode?: auto/queue/steer/restart}` |
| POST | `/api/threads/:id/answers` | `{requestId, answers: {questionId: value}}` |
| GET | `/api/media/:mediaId?zoom=1&colors=96&frames=16` | renders and returns `{key, kind, pages, frameMs?}` |
| GET | `/api/render/:key/:page.png` | one rendered page |

The bridge only renders media that it found in a thread's messages, and it looks media up by an
opaque id, never by a raw path.

## Layout

```
bridge/            Node bridge (no build step)
  src/server.js    HTTP API
  src/t3.js        T3 MCP client + sign-in
  src/threads.js   thread/message shaping, media registry
  src/text.js      markdown → watch text, media detection
  src/media.js     image / HTML / video → PNG pages
watch/             Zepp OS 4 app (zeus)
  app-side/        side service (phone): relays to the bridge, file transfer
  setting/         Zepp app settings page (bridge URL + key)
  page/gt/*        home, thread, compose, quick, viewer
  lib/ui.js        tiny scrolling layout kit
```

## Known limits / ideas

- Voice and keyboard input use the system `createKeyboard`. If the firmware or region doesn't
  offer them to apps, the compose screen says so, and Quick replies still work.
- Permission approvals (as opposed to questions) can't be answered through T3's MCP interface yet.
- Possible next steps: buzz the watch when a thread finishes (app-service polling), per-project
  filters, and custom quick replies set from the phone settings page.
