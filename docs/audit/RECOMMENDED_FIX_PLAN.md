# RECOMMENDED FIX PLAN

This remediation roadmap is strictly prioritized by **severity, blast radius, and engineering dependency order** so fixes do not conflict or mask downstream defects.

---

## Phase P0 — Emergency Stop-Ship Blockers (Server Crash, DoS & Unplayable Core Physics)

**Goal:** Stop 1-packet server crashes/exploits and make the player stand on solid ground with working Round-1 combat.

| Step | Bug IDs Resolved | Target Files | Concrete Action |
|---:|---|---|---|
| **P0.1** | `BUG-001`, `BUG-008`, `BUG-009`, `BUG-017` | `server/index.ts` | Add strict runtime validation wrapper for `socket.on("message")` (`msg !== null && typeof msg === "object"`), check `Object.hasOwn(WEAPONS, key)` on all dictionary lookups, validate `Number.isFinite` on all `C2SPlayerInput` numbers, validate `team` ∈ `["attackers", "defenders"]`, clamp `2 <= maxPlayers <= 10`, cap string lengths (`<= 32`), and set `maxHttpBufferSize: 16384` + per-socket rate limits. |
| **P0.2** | `BUG-002`, `BUG-003`, `BUG-011`, `BUG-022` | `src/game/systems/collision.ts`, `src/game/world.ts`, `src/game/boot.ts` | 1) Guard `initPhysics()` with a cached `wasmReady` promise + generation token and `world.free()` on dispose (`BUG-003`).<br>2) Fix `ColliderDesc.capsule(halfHeight, radius)` parameter order (`halfHeight = 0.46, radius = 0.38`) and exclude `playerCollider`/`playerBody` in `isPlayerGrounded()` (`BUG-011`).<br>3) Register floor collider (`y = 0`), `MAP_BLOCKS` wall/crate/barrier colliders, and map-perimeter colliders in Rapier (`BUG-002`).<br>4) Unify vertical coordinate origin so camera sits at `1.62 m` above floor and `fire()` raycasts directly from `this.camera.position` (`BUG-022`). |
| **P0.3** | `BUG-004`, `BUG-012` | `src/game/systems/round.ts`, `src/game/boot.ts` | 1) In `round.ts:119`, set `this.roundTimer = this.config.freezeTime` (`3s`) instead of `roundTime` (`75s`).<br>2) In `round.ts:164`, transition `"sideSwitch"` directly to `"buy"` without calling `nextRound()` a second time (restoring Round 2!).<br>3) Fix `winScore` in `boot.ts:155` to `Math.floor(GAME.MAX_ROUNDS / 2) + 1` (`2`).<br>4) In `boot.ts:beginMatch()`, either open `#buy-screen` cleanly for Round 1 or call `this.roundManager.startRound()` so active combat starts after the 3s freeze. |
| **P0.4** | `BUG-005`, `BUG-006`, `BUG-007` | `server/index.ts`, `src/game/systems/damage.ts` | 1) Replace `calculateDamage` with `applyDamage(hitTarget.health, hitTarget.armor, ...)` in `server/index.ts:597` (`BUG-005`).<br>2) Complete server 30 Hz round state machine (`active` timeout → `ending` → next round reset / `match_over` + `status = "finished"`, `BUG-006`).<br>3) Remove `&& room.status !== "in_progress"` from `handleLeaveRoom` and `disconnect` empty-room cleanup + add `lastActivity` TTL eviction (`BUG-007`). |

---

## Phase P1 — Single-Player Gameplay, Economy & Bot AI Correctness

**Goal:** Deliver a genuinely functional, balanced 3-round single-player tactical shooter.

| Step | Bug IDs Resolved | Target Files | Concrete Action |
|---:|---|---|---|
| **P1.1** | `BUG-014`, `BUG-035` | `src/game/ai/bot.ts`, `src/game/boot.ts`, `src/game/enemies.ts` | 1) Call `this.botManager.dispose()` at the top of `spawnBotsForRound()` and `beginMatch()` so dead bots and duplicate IDs `100..103` never persist across rounds.<br>2) Hide dead bot meshes (`group.visible = false`) when `dying <= 0`.<br>3) Enforce `world.lineOfSight` inside `BotController.perceive()`.<br>4) Fix `moveTowards` to use `this.config.speed * dt` with `this.world.moveCircle`.<br>5) Set `this.reloadTimer = this.weaponSpec.reload` on `"reloading"` and deduct `this.reserve`.<br>6) Pass `hit: boolean` and bot weapon range into `onBotFire` instead of reading player's `weaponSystem.getCurrentSpec().range`.<br>7) Remove unused legacy `EnemyManager` from `boot.ts`. |
| **P1.2** | `BUG-013`, `BUG-024` | `src/game/boot.ts`, `src/game/systems/weapons.ts`, `src/pages/Home.tsx` | 1) Make `EconomyManager` the single source of truth for `credits`; deduct purchases via `economy.purchase()` and grant `rewardRoundWin`/`rewardRoundLoss` in `onRoundEnded`.<br>2) Stop resetting `this.armor` and `this.currentWeapon` inside `resetPlayerState()` on round start (preserve survived/purchased gear; call `weaponSystem.resetRound()` on new buy phases).<br>3) Update `[data-buy="rifle"]` cost/ownership/disabled state in `updateBuyUI()` and sync 3D `weaponModels` visibility in `buy()`.<br>4) Defer `weaponSystem.reload()` until `reloadTimer <= 0`, and add `Digit3` keybind to re-equip `"pistol"`. |
| **P1.3** | `BUG-021`, `BUG-023`, `BUG-033`, `BUG-034`, `BUG-036` | `src/game/boot.ts`, `src/index.css`, `src/game/audio.ts`, `scripts/verify-game.mjs` | 1) Gate `stepPhysics(dt)` and `roundManager.update(dt)` so `"title"` and `"paused"` truly freeze solo simulation, and zero `playerBody` velocity in `resetPlayerState()`.<br>2) Stop fetching nonexistent `pistol/model.glb` (build compact `0.24m` procedural handgun mesh directly), fixing the 404 console error and oversized 1m fallback.<br>3) Replace Korean `"특수 요원"` with Arabic text via `textContent` and move `.mute-btn` clear of `.ammo-panel`. |

---

## Phase P2 — Multiplayer Protocol, Combat & Security Hardening

**Goal:** Align client/server coordinate frames, complete the browser multiplayer UI/client integration, and patch CVEs.

| Step | Bug IDs Resolved | Target Files | Concrete Action |
|---:|---|---|---|
| **P2.1** | `BUG-015`, `BUG-016` | `server/index.ts` | Align server movement basis vectors with client `(-sin(yaw), -cos(yaw))` / `(cos(yaw), -sin(yaw))`, normalize diagonal `(moveX, moveZ)`, clamp `dt <= 0.1`, enforce `MAP_BLOCKS` collision & ray-AABB occlusion on server, fix foot-origin `y = 0` hitbox heights (`head` sphere + `torso` cylinder), fix double headshot multiplier, and block movement/firing during `"buy"`/`"freeze"`. |
| **P2.2** | `BUG-010`, `BUG-019`, `BUG-025`, `BUG-026`, `BUG-031` | `src/game/net/client.ts`, `src/game/boot.ts`, `src/pages/Home.tsx`, `server/index.ts` | Set `playerId`/`roomCode` in `case "room_created"`; fix default port to `3001`; capture `reload` and `fire` booleans before clearing action flags; wire `onPlayerList`, `onReloaded`, `onMatchOver`, `onError`, and `networkClient.purchase()`; teleport players to authoritative spawns on `match_start`; purge disconnected ghost players; disconnect `networkClient` in `Game.dispose()`; add minimal Lobby UI (`Create/Join`, `Ready`, `Switch Team`, `Start Match`). |
| **P2.3** | `BUG-017`, `BUG-018`, `BUG-039` | `package.json`, `server/index.ts`, `src/game/boot.ts`, `src/game/net/client.ts` | Upgrade `socket.io` / `engine.io >= 6.6.12` / `ws >= 8.23.0` and `vitest`; stop broadcasting private `roomCode`s via `io.emit`; use `crypto.randomInt` for room codes; restrict CORS origins; gate `window.__gameTest` and `window.__networkClient` behind dev/test env flags. |

---

## Phase P3 — Build, Test Suite, Performance & Operational Readiness

| Step | Bug IDs Resolved | Target Files | Concrete Action |
|---:|---|---|---|
| **P3.1** | `BUG-020`, `BUG-027`, `BUG-030`, `BUG-037` | `tsconfig*.json`, `playwright.config.ts`, `tests/multiplayer.e2e.ts`, `src/game/net/multiplayer.test.ts`, `.gitignore` | Fix `tsconfig.server.json` paths/emit and include in `tsconfig.json`; enable `noUnusedLocals: true`; make `playwright.config.ts` cross-platform (`env: { PORT: "31339" }`); replace raw TS strings in `multiplayer.e2e.ts`; fix vacuous disconnect test in `multiplayer.test.ts`; untrack `test-results/` and `environment.yml`; add floor `y` assertions to `verify-game.mjs`. |
| **P3.2** | `BUG-028`, `BUG-029`, `BUG-032`, `BUG-040` | `vite.config.ts`, `package.json`, `src/game/boot.ts`, `src/game/ai/bot.ts`, `server/index.ts` | Throttle `player_input` to 30 Hz and coalesce server room snapshots; remove duplicate `public/rapier_wasm3d_bg.wasm` and unused `phaser`/`lucide-react`; code-split `three` & `rapier`; eliminate `new THREE.Vector3` allocations in `BotController`; add `/healthz`, `SIGTERM` graceful shutdown, and reconnect tokens on `server/index.ts`. |
