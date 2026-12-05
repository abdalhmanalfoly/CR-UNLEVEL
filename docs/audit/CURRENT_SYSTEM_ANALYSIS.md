# CURRENT SYSTEM ANALYSIS

This document describes **how SANDLINE actually executes today** based on full static tracing and live runtime instrumentation — separating intended design from actual behavior.

---

## 1. High-Level Architecture

SANDLINE is a two-process TypeScript application with **no database** and **no HTTP REST API**:

```mermaid
flowchart LR
  subgraph Browser["Browser Client (Vite + React 19 + Three.js + Rapier3D WASM)"]
    HTML["index.html"] --> Main["src/main.tsx\n(StrictMode + BrowserRouter)"]
    Main --> Home["src/pages/Home.tsx\n(Canvas + Static RTL DOM Overlay)"]
    Home -->|"useEffect: startGame(canvas, mp)"| Boot["src/game/boot.ts\n(Game God-Class, 1,064 LOC)"]
    Boot --> Loop["engine.ts\n(60 Hz Fixed Step + rAF Render)"]
    Boot --> World["world.ts\n(Three.js Arena + Unused moveCircle)"]
    Boot --> Rapier["systems/collision.ts\n(Rapier WASM Capsule — NO Floor/Walls)"]
    Boot --> Bots["ai/bot.ts\n(Client FSM Bots)"]
    Boot --> Sys["systems/{round,economy,weapons,damage,team}.ts"]
    Boot --> NetC["net/client.ts\n(Socket.IO Singleton)"]
  end

  subgraph NodeServer["Multiplayer Server (server/index.ts, 796 LOC)"]
    IO["Socket.IO Server\n(Single 'message' Envelope)"] --> Handlers["Room / Ready / Input / Combat / Purchase Handlers"]
    Handlers --> Rooms["In-Memory Maps:\nrooms, socketToRoom, socketToPlayerId"]
    Tick["30 Hz setInterval Tick"] --> Rooms
  end

  NetC <-->|"WebSocket / Polling\n(?mp=1)"| IO
```

---

## 2. Actual Execution Flow — Boot & Initialization

1. `index.html` mounts `/src/main.tsx`, rendering `<StrictMode><BrowserRouter><App /></BrowserRouter></StrictMode>`.
2. `Home.tsx` renders `<canvas id="game-canvas">` plus all HUD elements and four modal `<section>` overlays (`#title-screen`, `#buy-screen`, `#pause-screen`, `#end-screen`). React never re-renders after mount; `boot.ts` mutates DOM nodes directly via `document.getElementById(id)`.
3. `Home.tsx`'s `useEffect` parses `window.location.search`:
   - Without `?mp=1`, `multiplayer` is `undefined` (Solo mode).
   - With `?mp=1`, `multiplayer` defaults `serverUrl` to `http://localhost:31337` (**mismatching** `server/index.ts`'s port `3001`, `BUG-019`).
4. `startGame(canvas, multiplayer)` (`boot.ts:1056–1063`):
   - Calls `stopGame()` synchronously.
   - Instantiates `new Game(canvas, multiplayer)`, which **immediately starts the 60 Hz `GameLoop`** (`this.loop.start()` at line 179) *before* physics is initialized!
   - Asynchronously calls `await initPhysics({ x: 0, y: -26, z: 0 })` and `await createPlayerCapsuleAsync({ x: 0, y: 1.68, z: 13.5 }, 0.38, 1.68)`.
   - In React `StrictMode` (dev), `Home` unmounts and remounts before `await initPhysics` resolves, causing two overlapping `RAPIER.init()` calls against module-level singletons (`BUG-003`).
   - Simultaneously, `void this.loadWeapons()` fetches `assets/weapons/{pistol,rifle,sniper}/model.glb`. Because `public/assets/weapons/pistol/model.glb` does not exist, the browser logs a 404 error (`BUG-021`) and `boot.ts` builds a 1.0-meter procedural box/cylinder fallback (`BUG-034`).
   - While sitting on the Title Screen (`mode === "title"`), `Game.update(dt)` runs `stepPhysics(dt)` every 1/60s (`boot.ts:838`), accelerating `playerBody` downward through empty space (`BUG-002`, `BUG-023`).

---

## 3. Actual Execution Flow — Single-Player Match Lifecycle

### 3.1 Intended vs. Actual Round 1 Flow
- **Intended:** Title → Buy (or Active Round 1) → Eliminate 4 bots within 75s → Round Summary / Buy Screen (with win/loss credit reward) → Round 2 (6 bots) → Round 3 (7 bots) → Victory/Defeat screen.
- **Actual (`boot.ts:491–505` + `round.ts:98–128`):**
  1. Pressing `Space` or `#start-btn` calls `beginMatch()`.
  2. `this.roundManager.startMatch()` transitions `RoundManager` to `"buy"` (`buyTimer = 20`, `roundTimer = 75`) and invokes `onRoundStateChanged("buy")` → `openBuy()` → `setMode("buy")`.
  3. Four lines later (`boot.ts:503`), `beginMatch()` calls `this.setMode("playing")`, **hiding `#buy-screen` while leaving `RoundManager` in `"buy"`**.
  4. `resetPlayerState()` teleports `playerBody` to `(0, 1.68, 13.5)` without zeroing its accumulated downward velocity (`linvel.y`), and because Rapier contains **zero floor or wall colliders** (`BUG-002`), the player falls straight below `y = 0` (`y = -15.7m` within ~2 seconds).
  5. For `t = 0..20s` (`stateName === "buy"`), `fire()` (`boot.ts:630`) and `botManager.update()` (`boot.ts:918`) both return early because `stateName !== "active"`. The HUD clock displays `roundTimeLeft` (`01:15` frozen).
  6. At `t = 20s`, `buyTimer` reaches `0` (`round.ts:117–119`), transitioning `RoundManager` to `"freeze"` — but erroneously setting `this.roundTimer = this.config.roundTime` (**75 seconds** instead of `freezeTime = 3s`, `BUG-012`).
  7. For `t = 20..95s` (`stateName === "freeze"`), shooting and bots remain completely disabled (`BUG-004`).
  8. At `t = 95s`, `RoundManager` finally enters `"active"` (`75s`), by which time the player is thousands of meters below the map out of weapon and bot detection range.

### 3.2 Round Progression, Bot Spawning & Economy Flow
- When Round 1 ends (`ending` 8s), `nextRound()` (`round.ts:218–237`) increments `round` to `2`, sees `!this.sideSwitched && 2 % 2 === 0`, and enters `"sideSwitch"` for 8s. When `"sideSwitch"` finishes (`round.ts:162–165`), it calls `nextRound()` **a second time**, incrementing `round` to **`3`** and entering `"buy"` — **completely skipping Round 2** (`BUG-012`).
- `onRoundEnded` (`boot.ts:487–489`) only displays a banner; it never calls `economy.rewardRoundWin` or `economy.rewardRoundLoss` (`BUG-013`).
- On `#buy-screen`, purchasing Armor (`$650`) sets `this.armor = 50` and deducts `$650` from `this.credits` (but **not** from `EconomyManager`, `BUG-013`). Clicking `#next-round-btn` calls `beginRound()` → `resetPlayerState()`, which immediately **resets `this.armor = 0` and `this.currentWeapon = "pistol"`**, while `EconomyManager` refunds all spent credits on the next bot kill (`BUG-013`).
- `spawnBotsForRound()` (`boot.ts:517–528`) spawns bots with hardcoded IDs `100..106` without disposing previous-round bots. `BotManager.damageBot(botId)` uses `this.bots.find(b => b.id === botId)`, matching the **dead Round-1 bot** first and returning `false`, rendering bots `100..103` immortal in subsequent rounds (`BUG-014`).

---

## 4. Actual Execution Flow — Multiplayer Mode (`?mp=1`)

1. **Connection & Room Setup:**
   - `Home.tsx` passes `{ serverUrl, playerName, room }` to `startGame`.
   - `Game` connects `networkClient` (`src/game/net/client.ts`). On connect, if `room` is absent, client sends `create_room`; otherwise `join_room`.
   - **Defect (`BUG-010`):** On `room_created`, `NetworkClient` invokes `onRoomCreated` (setting `Game.myPlayerId`) but **fails to set `NetworkClient.playerId` or `NetworkClient.roomCode`**, leaving `networkClient.myPlayerId === null` and `isInRoom === false`.
   - **Defect (`BUG-017`):** Every `create_room`, `join_room`, and `leave_room` calls `broadcastRoomList()`, emitting every active `roomCode` to **every connected socket globally** (`io.emit`).
   - There is **no lobby UI** in `Home.tsx` for ready-up, team selection, or starting a match; multiplayer matches can only be started by scripting `window.__networkClient` in DevTools.
2. **Match Start & Input Loop:**
   - Host requires `>= 2` ready players to trigger `startMatch(room)` (`server/index.ts:489`).
   - Server sets `room.status = "in_progress"`, `room.roundState = "buy"`, assigns spawn coordinates, and broadcasts `match_start`.
   - Client `onMatchStart` (`boot.ts:248–273`) sets `mode = "playing"` (ignoring `roundState === "buy"`), never teleports the local player to their server spawn, spawns remote players at `(0, 1.68, 0)` instead of `p.position`, and leaves `roundManager.stateName === "menu"` (`BUG-010`).
   - Every 60 Hz update tick (`boot.ts:922–934`), client sends `player_input` (`BUG-028`), where `reload` is always `false` because `consumeAction("KeyR")` was already consumed at line 828 (`BUG-010`).
3. **Server Simulation & Combat (`server/index.ts:499–658`):**
   - Server rejects diagonal movement (`|moveX| + |moveZ| > 1.5`, `BUG-015`), computes `dx = sin(yaw)*moveX*dist, dz = cos(yaw)*moveZ*dist` (reversed forward, broken strafe, `BUG-015`), performs **zero wall/boundary collision**, allows free `switchWeapon` to any weapon with full ammo (`BUG-008`), allows shooting during `buy`/`freeze` (`BUG-016`), checks hits via a $36.4^\circ$ cone (`dot > 0.95`) with impossible level-ground headshots (`BUG-016`), and overwrites `hitTarget.health = 100 - finalDamage` (`BUG-005`).
   - After team elimination sets `roundState = "ending"`, the 30 Hz tick loop never advances to Round 2 or `match_over` (`BUG-006`), and empty `in_progress` rooms are never garbage-collected (`BUG-007`).
