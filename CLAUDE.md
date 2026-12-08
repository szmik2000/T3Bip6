# T3Bip6

Zepp OS 4 watch app for **Amazfit Bip 6** (`390×450` AMOLED, `R=86` px corner radius) + Node (`>=22`) PC bridge (`bridge/`) + phone Side Service (`watch/app-side/`) talking to T3 Code via MCP (`/mcp`) and WebSocket (`/ws`, for usage limits).

## Layout
- `watch/lib/ui.js` — `Column` AMOLED kit (keep widgets inside corner-safe bounds; use `wirePress`, `whenIdle`, `trackAge`/`refreshAges`).
- `watch/lib/sendlock.js` — shared `globalData` in-flight (65s) & uncertain (10m) write lock for Compose/Quick.
- `watch/lib/files.js` — BLE image receiver, 16-file LRU, `evictKey(key, keepIndex)`.
- `watch/page/gt/{home,thread,actions,compose,quick,projects,usage,activity,remote,viewer}/index.page.js` — 10 ZML `BasePage` screens.
- `watch/app-side/{index,t3direct,shape}.js` — phone router (PC bridge first, T3 Connect direct fallback for text; bridge-only for Usage/Remote/Media).
- `bridge/src/{server,t3,threads,usage,remote,media,pairing,config}.js` — HTTP bridge on `:8787`.

## Build, verify, deploy
```powershell
# Syntax check all JS
Get-ChildItem bridge\src,watch -Recurse -Include *.js,*.mjs | Where-Object { $_.FullName -notmatch 'node_modules|dist|build' } | ForEach-Object { node --check $_.FullName }

# Watch build & deploy (requires Zepp phone app on Developer Mode -> + -> Bridge)
cd C:\git\T3Bip6\watch
npm run build         # zeus build
npm run deploy        # auto-pairs via temp bootstrap.js (restored to {} after), installs on Bip 6
npm run shot          # watch screenshot -> watch/dist/screenshots/*.png

# PC bridge (restart after editing bridge/src/)
cd C:\git\T3Bip6\bridge
npm start             # :8787 (pairing UI at http://127.0.0.1:8787/pair)
```
- If `npm run deploy` prints `"No watch found"`, ask the user to open Zepp Developer Bridge; don't loop retries.

## Critical invariants
- **Secrets:** Never read/print `bridge/.data/*`. Always leave `watch/app-side/bootstrap.js` as `export default {};`.
- **Parity:** Keep `watch/app-side/shape.js` in sync with `bridge/src/threads.js` (shaping, `beforePosition` cursors, `topPosition`, overlap+post-verify pagination, `ToolError`/`toolError`-only launch fallback).
- **Write safety:** Never auto-replay non-idempotent writes (`retry: false` / `idempotent: false`) after dispatch. Tag pre-dispatch failures `beforeSend: true` (incl. `err.cause?.code` `ECONNREFUSED`/`ENOTFOUND`); tag post-dispatch transport/5xx/parse failures `uncertain: true`.
- **Usage (`bridge/src/usage.js`):** No WebSocket in Zepp App-Side; live quotas require PC bridge + valid T3 session cookie (`/api/auth/session` must explicitly return `401/403` or `authenticated: false` before launching Chrome).
- **Retry pills:** Clear `this.state.sig = ""` before `load(true); render();` so an already-in-flight poll redraws cleanly on failure.
- **Versioning:** Bump `watch/app.json` (`version.code` & `version.name`) and `t3direct.js` `clientInfo.version` on shipped builds.
