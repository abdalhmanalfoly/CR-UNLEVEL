# PROJECT INVENTORY

## 1. Repository Overview

- **Project Name:** SANDLINE (`game-3d-app` v`0.0.0`)
- **Stack:** TypeScript `^5.9.3`, Vite `^7.2.2` (resolved `7.3.7`), React `^19.2.0`, React Router `^7.6.1`, Three.js `^0.180.0`, `@dimforge/rapier3d-compat` `^0.17.3`, Socket.IO / `socket.io-client` `^4.8.4`, Vitest `^3.2.4` (resolved `3.2.7`), Playwright `^1.56.1`, `tsx` `^4.23.15`
- **Git History:** 3 commits (`1c29e61 V-0.3.1` → `74f6797 MOVE` → `98426de arch`)
- **Total Tracked Files (`git ls-files`):** **68**
  - **65 text & image files** inspected in full (100% line-by-line coverage).
  - **3 binary assets** (`.glb` × 2, `.wasm` × 1) verified via file size, asset pipeline documentation (`CREDITS.md`), and live runtime loading in headless Chrome / Node.

---

## 2. Complete File-by-File Inventory

### 2.1 Root Configuration & Metadata (14 files)

| File Path | Size (Bytes) | Role | Inspection Status | Notable Issues Found |
|---|---:|---|---|---|
| `package.json` | 1,280 | NPM manifest, scripts, dependencies | Inspected (100%) | Unused `phaser`, `lucide-react` (`BUG-029`); vulnerable `socket.io`/`vitest` trees (`BUG-018`); no `start` production server script |
| `package-lock.json` | 134,353 | NPM lockfile v3 (265 total packages) | Inspected (header + `npm audit`) | Locks vulnerable `engine.io@6.6.5`, `ws@8.18.0`, `vitest@3.2.4`, `tinypool` (`BUG-018`) |
| `.gitignore` | 396 | Git ignore patterns | Inspected (100%) | Omits `test-results/` and `playwright-report/` (`BUG-037`) |
| `index.html` | 518 | Vite HTML entry (`#root` + `/src/main.tsx`) | Inspected (100%) | Sets `maximum-scale=1.0, user-scalable=no` (accessibility anti-pattern) |
| `vite.config.ts` | 406 | Vite bundler config (`base: './'`, `@` alias, `gameBuildOutput`) | Inspected (100%) | No `manualChunks` code-splitting (`3.37 MB` single JS bundle, `BUG-029`) |
| `vitest.config.ts` | 189 | Vitest runner config (`environment: "node"`) | Inspected (100%) | Cannot import `collision.ts`/`boot.ts` due to `@dimforge/rapier3d-compat` CJS-in-ESM crash (`BUG-027`) |
| `playwright.config.ts` | 732 | Playwright E2E config (`port 31339` + `3000`) | Inspected (100%) | Hardcodes `bash -c 'PORT=31339 ...'` which fails on Windows (`BUG-020`) |
| `tsconfig.json` | 250 | Solution TypeScript config | Inspected (100%) | References `app` and `node` only; omits `tsconfig.server.json` (`BUG-027`) |
| `tsconfig.app.json` | 928 | Client `src/` TypeScript config (`strict: true`, `noUnusedLocals: false`) | Inspected (100%) | Disables `noUnusedLocals`/`noUnusedParameters`, hiding 55+ unused symbols tied to real bugs |
| `tsconfig.node.json` | 613 | Node config (`include: ["vite.config.ts"]`) | Inspected (100%) | Excludes `scripts/build-output.ts`, `playwright.config.ts`, `vitest.config.ts` |
| `tsconfig.server.json` | 186 | Server TypeScript config | Inspected (100%) | Broken `"../src/shared/types.ts"` path + `TS5096` blocks JS emit (`BUG-027`) |
| `environment.yml` | 227 | Conda notebook config | Inspected (100%) | Leftover artifact with hardcoded `prefix: "D:\\collega active\\CR\\.conda"` (`BUG-037`) |
| `README.md` | 9 | Repository README | Inspected (100%) | Contains only `"BE TO BE "` (`BUG-037`) |
| `CREDITS.md` | 1,152 | Asset attribution & license notes | Inspected (100%) | Explicitly notes weapon geometry lacked a separate CC license (`BUG-039`) |
| `info.md` | 10,468 | Upstream `game-3d` scaffold template guide | Inspected (100%) | Outdated template instructions relative to current 1,064-line `boot.ts` (`BUG-038`) |

*(Note: 15 root files total including `info.md`.)*

### 2.2 Frontend Shell & Styles (4 files)

| File Path | Size (Bytes) | Lines | Role | Inspection Status | Notable Issues Found |
|---|---:|---:|---|---|---|
| `src/main.tsx` | 331 | 13 | React root (`StrictMode` + `BrowserRouter`) | Inspected (100%) | `StrictMode` double-mount triggers Rapier WASM singleton race (`BUG-003`) |
| `src/App.tsx` | 208 | 10 | Single route `/` → `<Home />` | Inspected (100%) | No catch-all `*` route (non-root URLs render blank screen) |
| `src/pages/Home.tsx` | 7,192 | 89 | Canvas mount (`startGame`/`stopGame`) + Arabic RTL HUD & modal DOM | Inspected (100%) | Default MP port `31337` vs `3001` (`BUG-019`); Rifle hardcoded `"مملوك"`, Sniper `$1,200` vs `$2,400` (`BUG-013`); false pause copy (`BUG-023`) |
| `src/index.css` | 12,197 | 2 | Minified full-bleed HUD, screens, scope, responsive CSS | Inspected (100%) | `.mute-btn` overlaps `.ammo-panel` in `"playing"` mode (`BUG-033`) |

### 2.3 Game Core, AI, Network & Subsystems (18 files)

| File Path | Size (Bytes) | Lines | Role | Inspection Status | Notable Issues Found |
|---|---:|---:|---|---|---|
| `src/game/boot.ts` | 47,384 | 1,064 | God-object `Game` class orchestrating rendering, physics, UI, bots, audio, MP | Inspected (100%) | `BUG-002`, `BUG-004`, `BUG-010`, `BUG-013`, `BUG-014`, `BUG-022`, `BUG-023`, `BUG-024`, `BUG-028`, `BUG-031`, `BUG-032`, `BUG-034`, `BUG-036`, `BUG-039` |
| `src/game/config.ts` | 6,609 | 186 | Game constants, `WEAPONS`, `EQUIPMENT`, `MAP_BLOCKS`, spawns, `mulberry32` | Inspected (100%) | `armorPen`, `CROUCH_SPEED`, `BOMB_SITES`, grenades/defuseKit/helmet unused |
| `src/game/engine.ts` | 1,576 | 49 | Fixed 60 Hz timestep `GameLoop` | Inspected (100%) | `alpha` interpolation factor ignored by `boot.ts` |
| `src/game/input.ts` | 7,249 | 175 | Keyboard, mouse pointer-lock/drag, dual-stick touch input | Inspected (100%) | Unnormalized diagonal `(±1, ±1)` triggers server `"Invalid movement"` (`BUG-015`); touch cannot fire/reload/aim-toggle |
| `src/game/world.ts` | 8,418 | 171 | Three.js procedural desert arena, obstacles, `moveCircle`, `lineOfSight` | Inspected (100%) | `moveCircle` never called for player or bots (`BUG-002`, `BUG-014`) |
| `src/game/effects.ts` | 4,314 | 83 | Pooled tracers, impact particle bursts, camera muzzle flash | Inspected (100%) | `QUALITY.PARTICLES_HIGH` (240) buffer allocated while `burst()` caps at `PARTICLES_LOW` (90) |
| `src/game/audio.ts` | 5,078 | 90 | Web Audio procedural SFX, ambient drone, `localStorage` mute | Inspected (100%) | Uncancelled `setTimeout` in `reload()` (`BUG-036`) |
| `src/game/enemies.ts` | 7,992 | 182 | Legacy `Enemy` / `EnemyManager` (rusher/rifle/heavy) | Inspected (100%) | Dead legacy system still allocating 7 scene groups & queried per shot (`BUG-035`) |
| `src/game/state.ts` | 1,338 | 42 | `GameStateMachine` (`title`/`playing`/`paused`/`gameover`) | Inspected (100%) | 100% dead code — never imported anywhere (`BUG-035`) |
| `src/game/storage.ts` | 1,053 | 36 | Defensive `localStorage` wrapper + `highScore` | Inspected (100%) | `highScore` written in `endMatch()` (`boot.ts:575`) but never displayed in UI |
| `src/game/types.ts` | 1,066 | 42 | `Vec3`, `CameraRig`, generic `Pool<T>` | Inspected (100%) | 100% dead code — never imported anywhere (`BUG-035`) |
| `src/game/ai/bot.ts` | 15,243 | 436 | `BotController` 18-state FSM + `BotManager` | Inspected (100%) | Zero LOS/wall collision, `dt * 0.016` double-scaled movement, 0ms reload, duplicate ID invincibility (`BUG-014`) |
| `src/game/systems/collision.ts` | 5,361 | 163 | Rapier3D WASM singleton wrapper | Inspected (100%) | No ground/wall colliders (`BUG-002`), StrictMode race (`BUG-003`), swapped capsule args & self-raycast (`BUG-011`) |
| `src/game/systems/damage.ts` | 2,816 | 104 | `calculateDamage` and `applyDamage` | Inspected (100%) | Misleading `remainingHealth = 100 - finalDamage` causes server healing bug (`BUG-005`); headshot double-multiplier (`BUG-016`) |
| `src/game/systems/economy.ts` | 2,211 | 78 | `EconomyManager` team credit ledger | Inspected (100%) | Out-of-sync with `boot.ts:credits`, causing full purchase refunds on next kill (`BUG-013`) |
| `src/game/systems/round.ts` | 7,460 | 244 | `RoundManager` round/bomb/match state machine | Inspected (100%) | 75s freeze on natural buy expiry, skips Round 2 (`BUG-012`), unused bomb states |
| `src/game/systems/team.ts` | 2,189 | 84 | `TeamManager` team metadata & stats | Inspected (100%) | `recordKill` and `getAlive` never used by `boot.ts` gameplay logic |
| `src/game/systems/weapons.ts` | 5,595 | 142 | `WeaponSystem` inventory, ammo, equipment | Inspected (100%) | Immediate `reload()` ammo transfer enables reload-cancel (`BUG-024`); `resetRound()` never called (`BUG-013`) |
| `src/game/net/client.ts` | 8,714 | 226 | `NetworkClient` Socket.IO client wrapper | Inspected (100%) | Omits `this.playerId`/`this.roomCode` on `room_created` (`BUG-010`); exposes `window.__networkClient` (`BUG-039`) |
| `src/shared/types.ts` | 5,583 | 266 | Shared C2S / S2C protocol interfaces | Inspected (100%) | Declares `C2SChat`, `S2CPlayerJoined`, `S2CPlayerSpawned`, `S2CMatchOver` unused/unhandled by server (`BUG-025`) |

*(Note: 20 files in `src/game/` + `src/shared/` excluding `*.test.ts`.)*

### 2.4 Backend Multiplayer Server & Build/Verify Scripts (3 files)

| File Path | Size (Bytes) | Lines | Role | Inspection Status | Notable Issues Found |
|---|---:|---:|---|---|---|
| `server/index.ts` | 25,033 | 796 | Authoritative Socket.IO multiplayer server (30 Hz tick) | Inspected (100%) | `BUG-001`, `BUG-005`, `BUG-006`, `BUG-007`, `BUG-008`, `BUG-009`, `BUG-015`, `BUG-016`, `BUG-017`, `BUG-025`, `BUG-026`, `BUG-028`, `BUG-040` |
| `scripts/build-output.ts` | 5,027 | 102 | Custom Vite post-build SHA-256 output verifier & stale file pruner | Inspected (100%) | Works cleanly; excluded from `tsconfig.node.json` |
| `scripts/verify-game.mjs` | 11,031 | 218 | Headless Playwright smoke & WASD direction self-check | Inspected (100%) | Fails with exit code 1 due to missing `pistol/model.glb` 404; lacks `.glb` MIME & Windows Chrome paths (`BUG-021`) |

### 2.5 Test Suites & Committed Failure Artifacts (9 files)

| File Path | Size (Bytes) | Role | Inspection Status | Notable Issues Found |
|---|---:|---|---|---|
| `src/game/systems/systems.test.ts` | 9,059 | Unit tests (26 tests) for `damage`, `round`, `economy`, `weapons`, `team` | Inspected & Executed | Passes 26/26, but misses `RoundManager` 75s freeze & Round-2 skip by testing `0.01s` timers (`TEST_COVERAGE_AUDIT.md`) |
| `src/game/net/multiplayer.test.ts` | 9,802 | Socket.IO integration tests (6 tests on port `31337`) | Inspected & Executed | Disconnect test awaits 6s timeout *before* calling `a.disconnect()` (`BUG-030`) |
| `src/game/net/multiplayer2.test.ts` | 10,857 | Socket.IO combat/respawn tests (2 tests on port `31338`) | Inspected & Executed | Masks `BUG-005` & `BUG-008` by switching to free unowned `sniper` (110 dmg ≥ 100) during `buy` phase |
| `tests/multiplayer.e2e.ts` | 5,045 | Playwright 2-browser E2E suite (2 tests) | Inspected & Executed | Fails 100% due to 4 distinct bugs (`BUG-020`) |
| `test-results/.last-run.json` | 151 | Committed Playwright failure summary | Inspected (100%) | Confirms prior E2E failures (`BUG-037`) |
| `test-results/...isolated.../error-context.md` | 8,209 | Committed Playwright failure snapshot | Inspected (100%) | Documents `__roomCode` timeout |
| `test-results/...isolated.../test-failed-1.png` | 4,254 | Blank white PNG failure screenshot | Inspected (image) | Tracked build/test artifact (`BUG-037`) |
| `test-results/...isolated.../test-failed-2.png` | 504,896 | Title-screen PNG failure screenshot | Inspected (image) | Tracked build/test artifact (`BUG-037`) |
| `test-results/...two-bro.../error-context.md` | 8,244 | Committed Playwright failure snapshot | Inspected (100%) | Documents `SyntaxError` / timeout |
| `test-results/...two-bro.../test-failed-1.png` | 507,768 | Title-screen PNG failure screenshot | Inspected (image) | Tracked build/test artifact (`BUG-037`) |

*(Note: 10 files total across `src/**/*.test.ts`, `tests/`, and `test-results/`.)*

### 2.6 Binary Public Assets (3 files) & Existing Architecture Docs (13 files)

| Path / Group | Size (Bytes) | Inspection Method | Findings |
|---|---:|---|---|
| `public/assets/weapons/rifle/model.glb` | 3,108,708 | Loaded in headless Chrome (`__ASSETS_READY__`); size/credits checked | Loads cleanly; 3.11 MB uncompressed asset; license unverified (`BUG-039`); **`public/assets/weapons/pistol/model.glb` is MISSING (`BUG-021`)** |
| `public/assets/weapons/sniper/model.glb` | 1,690,384 | Loaded in headless Chrome (`__ASSETS_READY__`); size/credits checked | Loads cleanly; 1.69 MB uncompressed asset; license unverified (`BUG-039`) |
| `public/rapier_wasm3d_bg.wasm` | 1,698,091 | Loaded & executed in Node/Chrome | **100% redundant in client build** (`@dimforge/rapier3d-compat` already embeds WASM as base64 inside the 3.37 MB JS bundle, `BUG-029`) |
| `docs/architecture/README.md` + `01`..`12_*.md` (13 files) | 103,666 | Read in full (100%) | Contains valuable partial analysis (`CRIT-1..3`) but inaccurately certifies Solo physics, wall collision, bot LOS, and `verify-game.mjs` as working (`BUG-038`) |

---

## 3. Environment Variables Inventory

| Variable | File & Line | Default | Purpose | Audit Observation |
|---|---|---|---|---|
| `PORT` | `server/index.ts:22` | `3001` | TCP port for Socket.IO HTTP server | Mismatches `Home.tsx:12` default `31337` (`BUG-019`); `Number(process.env.PORT \|\| 3001)` yields `NaN` if invalid string set |
| `CLIENT_ORIGIN` | `server/index.ts:33` | `"*"` | Socket.IO CORS `origin` | Paired with `credentials: true` (`BUG-017`) |
| `CHROMIUM_PATH` | `scripts/verify-game.mjs:70` | `undefined` | Optional override path to Chrome/Chromium binary | Required on Windows when Playwright bundled browsers are absent (`BUG-021`) |
