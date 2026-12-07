# T3Bip6 — notes for coding agents

Zepp OS 4 watch app (Amazfit Bip 6, 390×450) + Node bridge for reading/replying to T3 Code threads.
See README.md for the architecture.

## Deploying to the user's watch (no QR)

```powershell
cd C:\git\T3Bip6\watch
npm run deploy        # build + install on the watch via Zepp Developer Bridge
npm run shot          # screenshot of the watch screen -> watch/dist/screenshots/*.png (path printed as "SCREENSHOT <path>")
npm run deploy:shot   # install, wait 5 s, screenshot
```

- Requires the Zepp phone app to be on **Developer Mode → + → Bridge** (screen kept open). If the script prints
  "No watch found", ask the user to open that screen, then retry. Do not loop retries.
- Fallback when the bridge isn't available: `zeus preview` (interactive; pipe `\r` after ~10 s to pick
  "Amazfit Bip 6"), then turn the terminal QR into a PNG for the user to scan.
- Simulator: `zeus dev` once a Device Simulator is running in the Zepp OS Simulator app.

## Bridge

- Runs on port 8787 (`npm start` in `bridge/`, or `start-bridge.cmd`). Restart it after editing `bridge/src`.
- Secrets live in `bridge/.data/` (git-ignored): API key, T3 MCP token, remote-view session. Never print them.
- Pairing code for the phone: http://127.0.0.1:8787/pair (shown only to localhost).

## Code conventions

- Watch pages use ZML `BasePage` and the `Column` layout kit in `watch/lib/ui.js`.
- `watch/app-side/shape.js` mirrors the bridge's thread shaping for direct (T3 Connect) mode; keep both in sync.
- Bump `watch/app.json` version when shipping a build.
