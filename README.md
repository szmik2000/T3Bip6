# T3Bip6

Read and reply to your **T3 Code** sessions from an **Amazfit Bip 6** (Zepp OS 4).

> Unofficial community project. Not affiliated with or endorsed by T3 Code, T3 Chat or Zepp/Amazfit.
> The watch app's display name "T3 Chat" only describes what it does.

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
- **Projects**: browse by project, then start a **new thread** there by voice or typing.
- **Stop** a running agent. **Activity** shows the agent's recent steps (commands, edits, tool calls).
- **Quick replies** can be customised in the Zepp app settings (separate them with `|`).
- **Remote T3**: the real T3 web UI, mirrored from headless Chrome on the PC at watch size.
  Tap = tap, swipe up/down = scroll, swipe left = toolbar (Type, Voice, Enter, Esc, Back, Home,
  Zoom, Reload, Exit), swipe right = leave. A frame is ~18 KB and refreshes every 4 s. This is the
  way to handle **permission approvals** and anything the native screens don't cover.
- **Answer agent questions**: when a thread is waiting on a multiple-choice question, the
  options appear as buttons. Permission approvals still need T3 itself.
- **Media**: any image, HTML file, video or web link that a message mentions gets a button.
  The bridge renders it on the PC (headless Chrome for HTML, ffmpeg for video frames, sharp
  for images) into 390×450 pages and sends them to the watch.
  - image / HTML: tap the right side for the next page, the left side for the previous one
  - video: frames play as a slideshow, and a tap pauses it

## 1. Bridge (PC)

Requirements: Node 22+, T3 Code running, Chrome or Edge, and `ffmpeg` on PATH (only for video).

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

### Pairing the phone

1. With the bridge running, open **http://127.0.0.1:8787/pair** on the PC. It shows the bridge URL and a 6-digit code.
2. In the **Zepp app**, open your watch, then **App settings → T3 Chat**. Enter the **Bridge URL** and the **Pairing code**.
3. The phone pairs right away (or the next time you open the watch app). The status line says "Paired ✓".

Pairing gives the phone the bridge API key, plus its own T3 token and your **T3 Connect** address.
It is a one-time step. After that the phone keeps itself paired: whenever it reaches the bridge, it refreshes
the bridge's addresses (LAN + Tailscale) and the T3 Connect URL, and renews its 30-day T3 token a week before
expiry (or right away if T3 rejects it). If the saved bridge address stops answering, it tries the others.
To make the LAN address permanent, give the PC a DHCP reservation in your router.

### Away from home (T3 Connect)

If T3 Connect is on (`t3 status`), T3 is already reachable over HTTPS from anywhere. That's the same
route the T3 phone app uses. After pairing, the phone uses it automatically whenever the PC bridge is
unreachable, for everything text-based: thread list, reading, replies, questions, Stop, new threads and Activity.
Media rendering and Remote T3 still need the bridge (same Wi-Fi or Tailscale).

## 2. Watch app

```powershell
cd C:\git\T3Bip6\watch
npm install
zeus preview      # pick "Amazfit Bip 6", then scan the QR in Zepp → Developer Mode → Scan
```

Then pair it (see above).

### Deploying without QR codes (Developer Bridge)

In the Zepp app, open **Developer Mode → + → Bridge** and keep that screen open. Then run:

```powershell
npm run deploy        # build + install on the watch
npm run shot          # screenshot of the watch -> watch/dist/screenshots/
npm run deploy:shot   # both
```

On the watch, open **T3 Chat** from the app list.

## Bridge API

All routes need the `x-api-key` header (or `?key=`).

| Method | Path | |
|---|---|---|
| GET | `/api/health` | bridge + T3 status |
| GET | `/api/projects` | projects, most recently used first |
| GET | `/api/threads?limit=20&projectId=` | thread summaries (optionally one project) |
| POST | `/api/threads` | start a thread `{projectId?, text}` |
| POST | `/api/threads/:id/stop` | interrupt the running turn |
| GET | `/api/threads/:id/activity?limit=25` | recent agent steps |
| GET | `/api/threads/:id?limit=6` | `{thread, messages[], questions[]}` |
| POST | `/api/threads/:id/messages` | `{text, mode?: auto/queue/steer/restart}` |
| POST | `/api/threads/:id/answers` | `{requestId, answers: {questionId: value}}` |
| GET | `/api/media/:mediaId?zoom=1&colors=96&frames=16` | renders and returns `{key, kind, pages, frameMs?}` |
| GET | `/api/render/:key/:page.png` | one rendered page |
| POST | `/api/remote/open` | `{threadId?, zoom?}`: open the mirrored T3 UI, returns `{key}` |
| GET | `/api/remote/frame` | current screenshot key (unchanged screen = same key) |
| POST | `/api/remote/tap` / `scroll` / `type` / `key` | `{x,y,w,h}` / `{dy}` / `{text, submit}` / `{key}` |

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
  src/remote.js    mirrored T3 web UI (headless Chrome, signed in with a pairing code)
watch/             Zepp OS 4 app (zeus)
  app-side/        side service (phone): relays to the bridge, file transfer
  setting/         Zepp app settings page (bridge URL + key)
  page/gt/*        home, projects, thread, activity, compose, quick, viewer, remote
  lib/files.js     receives images pushed over Bluetooth
  lib/ui.js        tiny scrolling layout kit
```

## Known limits / ideas

- Voice and keyboard input use the system `createKeyboard`. If the firmware or region doesn't
  offer them to apps, the compose screen says so, and Quick replies still work.
- Permission approvals can't be answered through T3's MCP interface, so use Remote T3 for those.
- The remote view signs in with a pairing code and keeps its session in `bridge/.data/remote-state.json`.
  Headless Chrome closes after 10 minutes without use.
- Possible next steps: buzz the watch when a thread finishes (app-service polling).

## License

MIT. See [LICENSE](LICENSE).
