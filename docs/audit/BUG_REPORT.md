# BUG REPORT — Complete Technical Defect Catalog (`BUG-001` – `BUG-040`)

## Summary Matrix

| Severity | Confirmed | High Confidence | Suspected | Total |
|---|---:|---:|---:|---:|
| **Critical** | 9 | 1 | 0 | **10** |
| **High** | 12 | 0 | 0 | **12** |
| **Medium** | 8 | 2 | 0 | **10** |
| **Low** | 5 | 0 | 0 | **5** |
| **Informational** | 0 | 3 | 0 | **3** |
| **Total** | **34** | **6** | **0** | **40** |

---

## Critical Findings (`BUG-001` – `BUG-010`)

### Bug ID: BUG-001

**Title:** Unauthenticated Remote Server Crash (DoS) via `null` or `undefined` Socket.IO `"message"` Payload

**Severity:** Critical

**Confidence:** Confirmed

**Category:** Security

**Location:**
- `server/index.ts`
- `io.on("connection")` → `socket.on("message", ...)`
- Lines 208–222

**Description:**
The multiplayer server casts every incoming `"message"` event payload directly to `{ type?: string; [key: string]: unknown }` and immediately dereferences `message.type` without checking whether `msg` is a non-null object. Emitting `null`, `undefined`, or no argument crashes the Node.js server synchronously.

**Expected Behavior:**
Non-object, `null`, or malformed socket payloads must be rejected safely with an `S2CError` response (or socket disconnect) without throwing an uncaught exception.

**Actual Behavior:**
Node.js throws an uncaught `TypeError: Cannot read properties of null (reading 'type')` (or `'undefined'`), terminating the entire multiplayer server process and dropping all active rooms and connected players.

**Root Cause:**
TypeScript's `as` cast (`const message = msg as ...`) erases runtime nullability checks at `server/index.ts:209–210`: `switch (message.type)`.

**Reproduction Steps:**
1. Run `npx vitest run --config docs/audit/repro/vitest.audit.config.ts`.
2. Or connect any Socket.IO client to `http://localhost:3001` and run `socket.emit("message", null)`.

**Evidence:**
- `server/index.ts:208–210`:
  ```ts
  socket.on("message", (msg: unknown) => {
    const message = msg as { type?: string; [key: string]: unknown };
    switch (message.type) {
  ```
- Live reproduction `SEC-CRASH-1` in `docs/audit/repro/server-and-systems.repro.ts`: caught `TypeError: Cannot read properties of null (reading 'type')`.

**Impact:**
Complete unauthenticated remote Denial of Service (CVSS ~7.5 High / Critical availability loss): a single unauthenticated WebSocket frame brings down the entire multiplayer backend for every room.

**Recommended Fix:**
Validate `if (!msg || typeof msg !== "object" || Array.isArray(msg) || typeof (msg as any).type !== "string")` at the top of `socket.on("message")` before dispatching, and wrap handler dispatch in a `try/catch` block.

**Regression Test:**
Connect a test client, emit `null`, `undefined`, `42`, `"str"`, `[]`, and `{}` on `"message"`, and assert the server remains alive, responds with `{ type: "error" }`, and continues serving other rooms.

---

### Bug ID: BUG-002

**Title:** Missing Ground and Obstacle Colliders in Rapier Physics World Causes Immediate Player Free-Fall Below the Map and Total Wall Noclip

**Severity:** Critical

**Confidence:** Confirmed

**Category:** Logic

**Location:**
- `src/game/systems/collision.ts` (`initPhysics`, `createPlayerCapsuleAsync`, `addWallCollider`), lines 13–38, 109–119
- `src/game/boot.ts` (`Game`, `update`, `startGame`), lines 16, 838, 899, 1061–1062
- `src/game/world.ts` (`addBlock`, `moveCircle`), lines 39–41, 69–77, 147–160

**Description:**
`startGame()` initializes a Rapier3D physics world with downward gravity `-26 m/s²` and creates a dynamic player rigid body at `(0, 1.68, 13.5)`, but **never creates a ground collider or any `MAP_BLOCKS` obstacle colliders** in Rapier. Furthermore, `World.moveCircle()` (the custom 2D AABB collision solver) is never called for the player. Consequently, the player free-falls straight through the floor (`y = 0`) into infinite empty void and walks unobstructed through all walls and map boundaries.

**Expected Behavior:**
The player should stand stably on the arena floor (`y = 0`), collide with all walls/crates/barriers in `MAP_BLOCKS`, and remain clamped within `[-GAME.MAP_X, GAME.MAP_X]` × `[-GAME.MAP_Z, GAME.MAP_Z]`.

**Actual Behavior:**
As soon as physics initializes, the player plunges below `y = 0` (`y = -15.74 m` within ~2 seconds), viewing the undersides of background sand dune cones against empty grey fog (`verification-shots/02-gameplay.png`), and can walk past perimeter walls (`z = 20.33 > 17.6`).

**Root Cause:**
`addWallCollider` is imported in `src/game/boot.ts:16` (`'addWallCollider' is declared but its value is never read`) and never invoked for the floor or `MAP_BLOCKS`. Meanwhile `World.floor` (`world.ts:39`) is a visual Three.js `PlaneGeometry` only, and `World.moveCircle` is called solely by the dead legacy `EnemyManager` (`enemies.ts:129`).

**Reproduction Steps:**
1. Run `npm run build && node docs/audit/repro/browser-physics-and-ui.mjs`.
2. Inspect `verification-shots/02-gameplay.png` generated by `scripts/verify-game.mjs`.

**Evidence:**
- Visual proof in `verification-shots/02-gameplay.png`: camera is underneath the map looking up at the inverted cone bases of distant dunes (`y = -1.4`).
- Browser telemetry (`browser-physics-and-ui.mjs`): `fallsWhilePaused.y1 = -15.73695`, `walkedOutOfMapBounds = { z: 20.325, passedPerimeterWallAt17: true }`.

**Impact:**
Single-player and multiplayer local physics are fundamentally unplayable: the arena floor and all cover/walls are non-physical illusions.

**Recommended Fix:**
In `initPhysics()` / `World` initialization, register a static ground cuboid collider (`addWallCollider(0, -0.5, 0, 50, 0.5, 50)`), iterate `MAP_BLOCKS` to call `addWallCollider(b.x, b.h / 2, b.z, b.w / 2, b.h / 2, b.d / 2)`, and add perimeter boundary colliders (after fixing `BUG-011` capsule dimensions).

**Regression Test:**
Launch the game in headless Chromium, start a match, wait 2,000 ms without input, assert `Math.abs(window.__gameProbe().y - expectedStandingY) < 0.05`, then hold `KeyS` for 2,000 ms and assert `window.__gameProbe().z < GAME.MAP_Z`.

---

### Bug ID: BUG-003

**Title:** React `StrictMode` Double-Mount Race Corrupts Rapier WASM Singleton in Development Mode

**Severity:** Critical

**Confidence:** High confidence

**Category:** Logic

**Location:**
- `src/game/systems/collision.ts` (`world`, `playerBody`, `initPhysics`, `disposePhysics`), lines 9–38, 159–163
- `src/pages/Home.tsx` (`useEffect`), lines 6–19
- `src/main.tsx`, line 9
- `src/game/boot.ts` (`startGame`, `stopGame`), lines 1056–1063

**Description:**
In development (`npm run dev`), React 19 `<StrictMode>` mounts `Home`, runs cleanup (`stopGame()`), and immediately mounts `Home` a second time. Because `Home.tsx` calls `void startGame(canvas)` asynchronously, the first `initPhysics()` call's `await RAPIER.init(...)` is still pending when `stopGame()` sets `world = null` and the second `startGame()` invokes `RAPIER.init(...)` concurrently.

**Expected Behavior:**
Rapid unmount/remount cycles (including React `StrictMode`) must initialize WASM exactly once and never create orphaned worlds, aliased Rust pointers, or race conditions.

**Actual Behavior:**
Concurrent `RAPIER.init()` invocations trigger WASM `RuntimeError: unreachable` / Rust unsafe aliasing panics or overwrite `world`/`playerBody` out of order, leaving `getPlayerPosition()` returning `null` or corrupting physics state in dev mode.

**Root Cause:**
`collision.ts` tracks readiness solely via `if (world) return;` (`line 14`), which remains `null` while `await RAPIER.init()` is in flight and is reset to `null` by `disposePhysics()` without awaiting or cancelling in-flight async initialization or calling `world.free()`.

**Reproduction Steps:**
1. Run `npm run dev` and open `http://localhost:3000` in Chromium with DevTools Console open under React `<StrictMode>`.
2. Observe double `startGame()` → `stopGame()` → `startGame()` overlapping `RAPIER.init()`.

**Evidence:**
- `src/pages/Home.tsx:17–18`: `void startGame(canvas, multiplayer); return () => stopGame()`.
- `src/game/systems/collision.ts:13–17`: no shared `wasmInitPromise` and no generation token guarding `createPlayerCapsuleAsync` after `stopGame()`.
- Documented live console trace in `docs/architecture/02_CURRENT_STATE_AUDIT.md:27–34`.

**Impact:**
Breaks local development workflow intermittently/deterministically depending on WASM fetch timing and leaks un-freed WASM linear memory on remounts (`world.free()` is never called in `disposePhysics()`).

**Recommended Fix:**
Cache a module-level `let wasmReady: Promise<void> | null = null` so `RAPIER.init()` executes at most once per page lifetime, increment a `sessionGeneration` counter in `stopGame()`/`disposePhysics()`, call `world?.free()` before nulling `world`, and abort `startGame()` if `sessionGeneration` changed while awaiting.

**Regression Test:**
Write an integration test calling `const p1 = startGame(c); stopGame(); const p2 = startGame(c); await Promise.allSettled([p1, p2]);` and assert zero console/page errors and a valid `getPlayerPosition()`.

---

### Bug ID: BUG-004

**Title:** Round 1 Single-Player 95-Second Combat Deadlock (`beginMatch` Suppresses Buy Screen While Leaving `RoundManager` in Non-Active State)

**Severity:** Critical

**Confidence:** Confirmed

**Category:** Logic

**Location:**
- `src/game/boot.ts` (`beginMatch`, `fire`, `onBotKilled`, `update`), lines 491–505, 630, 758, 918
- `src/game/systems/round.ts` (`startMatch`, `update`), lines 98–129

**Description:**
When starting a match from the Title Screen, `beginMatch()` calls `this.roundManager.startMatch()` (which enters `"buy"` state for 20s and opens `#buy-screen` via callback) and then immediately calls `this.setMode("playing")` (`boot.ts:503`), hiding `#buy-screen` while `RoundManager.stateName` remains `"buy"`. Combined with `BUG-012` (natural `"buy"` expiry sets `"freeze"` duration to 75s instead of 3s), `RoundManager.stateName` stays non-`"active"` for **95 full seconds**. During this entire 95-second window:
1. The player **cannot fire any weapon** (`fire()` line 630 checks `this.roundManager.stateName !== "active"`).
2. Bots **never move, perceive, or shoot** (`update()` line 918 checks `this.roundManager.stateName === "active"`).
3. Eliminating all bots during this window (`onBotKilled` line 758 checks `this.roundManager.stateName === "active"`) **fails to end the round**, stranding the player with `0 خصوم` ("0 enemies").

**Expected Behavior:**
Either Round 1 opens `#buy-screen` so the player can buy equipment and click `#next-round-btn` (`Space`) to enter a 3-second freeze → active combat, or `beginMatch()` immediately calls `this.roundManager.startRound()` so active combat starts after the 3-second freeze.

**Actual Behavior:**
Clicking "ابدأ المهمة" puts the player in the 3D view with a non-functional gun, frozen bots, and a HUD clock stuck at `01:15` for 20 seconds followed by a 75-second silent countdown before combat actually activates.

**Root Cause:**
Conflicting mode orchestration in `boot.ts:498–503`: `startMatch()` transitions to `"buy"` synchronously, and `beginMatch()` overwrites `this.mode` to `"playing"` without advancing `RoundManager` out of `"buy"`.

**Reproduction Steps:**
1. Run `node docs/audit/repro/browser-physics-and-ui.mjs`.
2. Observe `initialModeOverrodeBuy: true` and `eliminatingAllBotsInRound1DoesNotEndRound: { enemies: 0, mode: "playing", bannerActive: false }`.

**Evidence:**
- `src/game/boot.ts:498–504`:
  ```ts
  this.roundManager.startMatch(); // sets state="buy", calls openBuy() -> setMode("buy")
  ...
  this.setMode("playing");        // hides buy screen; state is still "buy"!
  ```
- Confirmed in `docs/audit/repro/logic.repro.ts` (`BUG-RND-4`) and `browser-physics-and-ui.mjs`.

**Impact:**
Every new single-player match appears completely broken for the first 95 seconds — guns do not fire, enemies stand motionless, and the HUD timer appears frozen for 20 seconds.

**Recommended Fix:**
Either let `beginMatch()` keep `#buy-screen` open in Round 1 (removing `this.setMode("playing")` at line 503 and spawning bots in `beginRound()`), or call `this.roundManager.startRound()` inside `beginMatch()` after fixing `BUG-012`. Also check `botManager.getAliveCount() === 0` upon entering `"active"`.

**Regression Test:**
Start a match, wait 3.5 seconds, click LMB, and assert `shots === 1`, `ammo === 11`, and `roundManager.stateName === "active"`.

---

### Bug ID: BUG-005

**Title:** Multiplayer Server Damage Calculation Resets Victim Health From `100` Instead of Subtracting From Current Health (Subsequent Hits Heal Injured Players)

**Severity:** Critical

**Confidence:** Confirmed

**Category:** Logic

**Location:**
- `server/index.ts` (`handlePlayerFire`), lines 595–601
- `src/game/systems/damage.ts` (`calculateDamage`), lines 74–84

**Description:**
`calculateDamage()` returns `remainingHealth: Math.max(0, 100 - finalDamage)` and `killed: finalDamage >= 100` (assuming full 100 HP, as noted by the inline comment `// caller applies to current health`, whereas `applyDamage()` subtracts `result.damage` from `currentHealth`). `server/index.ts:597–601` calls `calculateDamage()` instead of `applyDamage()` and assigns `hitTarget.health = result.remainingHealth` directly!

**Expected Behavior:**
Damage from multiple hits must subtract cumulatively from `hitTarget.health` (`Math.max(0, hitTarget.health - result.damage)`), killing the target when `hitTarget.health <= 0`.

**Actual Behavior:**
1. **Body shots from pistol (36), rifle (34), SMG (26), shotgun (18), and knife (55) can NEVER kill a player on the server**, even after 100 consecutive hits!
2. **Shooting an injured player with a weaker weapon HEALS them**: e.g., hitting a player with a Rifle (`100 → 66 HP`) and then hitting them with an SMG (`26` damage) raises their authoritative server health from **`66 HP` up to `74 HP`**!

**Root Cause:**
`server/index.ts:597–601` misuses `calculateDamage` instead of `applyDamage(hitTarget.health, hitTarget.armor, ...)`.

**Reproduction Steps:**
1. Run `npx vitest run --config docs/audit/repro/vitest.audit.config.ts`.
2. See `BUG-DMG-1` (`logic.repro.ts`) and step 3 of `BUG-MP-GAMEPLAY` (`server-and-systems.repro.ts`).

**Evidence:**
- `server/index.ts:597–601`:
  ```ts
  const result = calculateDamage(dmg, headshot ? "head" : "torso", hitTarget.armor, false);
  hitTarget.armor = result.remainingArmor;
  hitTarget.health = result.remainingHealth;
  if (result.killed) { ... }
  ```
- Live server test `BUG-MP-GAMEPLAY`: Player B took `34` rifle damage + `26` SMG damage (`60` total) and ended with `bState.health === 74`.

**Impact:**
Completely breaks authoritative multiplayer combat: 5 of 6 weapons are incapable of ever scoring a body-shot kill, and multi-attacker focus fire heals targets.

**Recommended Fix:**
Import and call `applyDamage(hitTarget.health, hitTarget.armor, baseDmg, region, hasHelmet)` in `server/index.ts:597` (and fix double headshot multiplication in `BUG-016`).

**Regression Test:**
In a live 2-client server test, fire 3 rifle torso shots (`3 × 34 = 102`) at a 100 HP opponent and assert `player_died` is emitted on the 3rd hit and health decreases monotonically (`100 → 66 → 32 → 0`).

---

### Bug ID: BUG-006

**Title:** Multiplayer Match Lifecycle Deadlocks After Round 1 (`ending` Never Advances, Active Timer Expiry Ignored, `match_over` Never Emitted)

**Severity:** Critical

**Confidence:** Confirmed

**Category:** Logic

**Location:**
- `server/index.ts` (`setInterval` tick loop and `handlePlayerFire`), lines 621–635, 729–790

**Description:**
The server's 30 Hz tick loop only implements two transitions: `buy → freeze` and `freeze → active`. It contains **zero logic** for:
1. Ending `"active"` when `room.roundTimer <= 0` (`time_expired`).
2. Advancing `"ending"` (set on team elimination at line 627) to Round 2 (`buy`) after an end-of-round delay.
3. Checking a winning score threshold (`MAX_ROUNDS` / `winScore`) or ever emitting `S2CMatchOver` (`type: "match_over"`) or setting `room.status = "finished"`.

**Expected Behavior:**
Expired `"active"` rounds award defenders a win; `"ending"` transitions after a short delay either to the next round's `"buy"` phase (resetting spawns, health, `roundEnded = false`, incrementing `round`) or to `"finished"` + `match_over`.

**Actual Behavior:**
If nobody dies, `room.roundTimer` counts down into `-Infinity` forever in `"active"`. Once one team is eliminated, `room.roundState` becomes `"ending"` and `room.roundEnded = true` permanently; 3 seconds later the dead victim respawns inside `"ending"` state, and no further rounds or score updates ever occur.

**Root Cause:**
Incomplete server state machine implementation in `server/index.ts:729–754`.

**Reproduction Steps:**
1. Start a 2-player multiplayer match, kill Player B with a sniper (`roundState` becomes `"ending"`, score `1–0`).
2. Wait 30+ seconds: `round` stays `1`, `roundState` stays `"ending"`, and `match_over` is never emitted.

**Evidence:**
- `server/index.ts:732–753`: only `if (room.roundTimer <= 0 && room.roundState === "buy")` and `else if (room.roundTimer <= 0 && room.roundState === "freeze")` exist.
- Zero occurrences of `"match_over"` or `"finished"` in `server/index.ts` outside TypeScript type imports.

**Impact:**
No multiplayer match can ever progress past Round 1 or conclude.

**Recommended Fix:**
Reuse or mirror `RoundManager` (once `BUG-012` is fixed) on the server so `"active"` timeout, `"ending"` → next round reset, and `match_over` / `room.status = "finished"` transitions are authoritatively driven by the server tick.

**Regression Test:**
Integration test with configurable short round timers verifying `buy → freeze → active → ending → Round 2 buy → ... → match_over` and `room.status === "finished"`.

---

### Bug ID: BUG-007

**Title:** Permanent Room Capacity Exhaustion (DoS) via Immortal Zombie `in_progress` Rooms

**Severity:** Critical

**Confidence:** Confirmed

**Category:** Security

**Location:**
- `server/index.ts` (`disconnect`, `handleCreateRoom`, `handleLeaveRoom`, `setInterval`), lines 248–257, 274–277, 427–431, 729–790

**Description:**
Both room cleanup paths explicitly skip rooms whose status is `"in_progress"`:
- `handleLeaveRoom` (line 427): `if (room.players.size === 0 && room.status !== "in_progress") { rooms.delete(roomCode); }`
- `disconnect` (line 249): `if (activePlayers.length === 0 && room.status !== "in_progress") { ... }`
Because `room.status` never leaves `"in_progress"` once a match starts (`BUG-006`), **every started match becomes an immortal 0-player zombie room** that stays in `rooms` forever and continues executing in the 30 Hz `setInterval` loop. Once 100 matches have been started (`MAX_ROOMS = 100`), `handleCreateRoom` permanently rejects all future rooms with `"Server at room capacity"`.

**Expected Behavior:**
When all players leave or remain disconnected past a grace timeout — regardless of whether `room.status` is `"waiting"`, `"in_progress"`, or `"finished"` — the room must be deleted from `rooms` and `broadcastRoomList()` updated.

**Actual Behavior:**
Started rooms with `playerCount: 0` persist indefinitely in `rooms` and `room_list`, permanently consuming `MAX_ROOMS` slots and CPU cycles.

**Root Cause:**
Misguided guard `&& room.status !== "in_progress"` combined with missing empty-room / stale-activity sweep (`room.lastActivity` is written at lines 291, 450, 475 but never read anywhere).

**Reproduction Steps:**
1. Run `npx vitest run --config docs/audit/repro/vitest.audit.config.ts`.
2. See step 6 of `BUG-MP-GAMEPLAY`: after both players emit `leave_room`, `room_list` still contains `{ roomCode, playerCount: 0, status: "in_progress" }`.

**Evidence:**
- `server/index.ts:427`: `if (room.players.size === 0 && room.status !== "in_progress") rooms.delete(roomCode);`
- Confirmed live in `docs/audit/repro/server-and-systems.repro.ts` (`zombie.playerCount === 0`, `zombie.status === "in_progress"`).

**Impact:**
Guaranteed Denial of Service in normal usage after 100 matches over server uptime, or deliberate DoS in < 2 seconds by two automated sockets cycling `create_room → set_ready → start_match → leave_room` 100 times.

**Recommended Fix:**
Delete any room immediately in `handleLeaveRoom` when `room.players.size === 0` (regardless of `status`), delete disconnected-only rooms in `disconnect` after the reconnect timeout regardless of `status`, and add periodic idle TTL eviction using `room.lastActivity`.

**Regression Test:**
Create a room, start a match, have all players leave, and assert `rooms.has(roomCode)` is `false` and 101 sequential matches can be created and closed without hitting `MAX_ROOMS`.

---

### Bug ID: BUG-008

**Title:** Prototype-Chain Lookup on `WEAPONS[item]` Corrupts Server Credits to `NaN` (Infinite Free Purchases) and Unchecked `switchWeapon` Grants Any Weapon + Infinite Ammo for Free

**Severity:** Critical

**Confidence:** Confirmed

**Category:** Security

**Location:**
- `server/index.ts` (`handlePlayerInput` lines 547–559; `handlePurchase` lines 702–724)

**Description:**
Two severe server-authority economy/loadout vulnerabilities exist:
1. **Prototype-chain `NaN` credit corruption (`handlePurchase`):** `const spec = WEAPONS[data.item]` performs an unguarded property lookup on a standard object. Sending `{ type: "purchase", item: "toString" }` (or `"valueOf"`, `"constructor"`) resolves `Object.prototype.toString` (truthy). `spec.cost` is `undefined`, so `spec.cost === 0` is `false` and `p.credits < spec.cost` (`800 < undefined`) is `false`. Line 708 executes `p.credits -= undefined`, setting `p.credits = NaN`! Thereafter, for **every** legitimate item (`"sniper"` $2400, `"rifle"` $1500, `"armor"` $650), `p.credits < cost` (`NaN < 2400`) evaluates to `false`, unlocking **unlimited free purchases**!
2. **Direct free weapon & infinite ammo bypass (`handlePlayerInput`):** Lines 547–559 allow `data.switchWeapon` to equip **any** weapon in `WEAPONS` without checking whether the player ever purchased it, and reset `p.ammo = spec.magazine; p.reserve = spec.reserve` on every switch — granting free `$2,400` snipers and instant 0ms infinite ammo refills by toggling weapons.

**Expected Behavior:**
1. Lookups into `WEAPONS` must validate `typeof item === "string" && Object.hasOwn(WEAPONS, item)`.
2. Server `RoomPlayer` must track an `ownedWeapons: Set<WeaponId>` and per-weapon ammo state so `switchWeapon` only equips owned weapons and preserves remaining magazine/reserve ammo.

**Actual Behavior:**
Any client can corrupt `p.credits` to `NaN` via `item: "toString"` to buy everything for free, or bypass `purchase` altogether via `switchWeapon: "sniper"`.

**Root Cause:**
Missing `Object.hasOwn` validation on dictionary lookups (`WEAPONS[key]`) and absence of per-player weapon ownership / per-slot ammo tracking on the server.

**Reproduction Steps:**
1. Run `npx vitest run --config docs/audit/repro/vitest.audit.config.ts`.
2. See steps 2 & 4 of `BUG-MP-GAMEPLAY` in `docs/audit/repro/server-and-systems.repro.ts`.

**Evidence:**
- `server/index.ts:702–708`:
  ```ts
  const spec = WEAPONS[data.item];
  if (!spec || spec.cost === 0) return;
  if (p.credits < spec.cost) { ... }
  p.credits -= spec.cost; // 800 - undefined === NaN
  ```
- Confirmed live: after `{ type: "purchase", item: "toString" }`, `score_update.credits` serialized as `null` (`NaN`) and `{ type: "purchase", item: "sniper" }` ($2,400) succeeded with initial $800 balance.

**Impact:**
Total breakdown of authoritative economy and ammo constraints in multiplayer.

**Recommended Fix:**
Validate `Object.hasOwn(WEAPONS, item)` before indexing `WEAPONS`, track `ownedWeapons` and `weaponAmmo: Map<WeaponId, { ammo: number; reserve: number }>` per `RoomPlayer`, and guard all numeric arithmetic with `Number.isFinite`.

**Regression Test:**
Send `{ type: "purchase", item: "toString" }`, `"__proto__"`, `"constructor"`, and `{ type: "player_input", switchWeapon: "sniper" }` from an $800 player; assert credits remain `800`, weapon remains `"pistol"`, and `S2CError` is returned.

---

### Bug ID: BUG-009

**Title:** Missing `Number.isFinite` Input Validation Allows `NaN` Position Injection on Server (Permanent God-Mode Invincibility and Remote Scene Corruption)

**Severity:** Critical

**Confidence:** Confirmed

**Category:** Security

**Location:**
- `server/index.ts` (`handlePlayerInput`, `handlePlayerFire`), lines 513–537, 581–593

**Description:**
`handlePlayerInput` computes `speed = Math.abs(data.moveX) + Math.abs(data.moveZ)` without validating that `moveX`, `moveZ`, `yaw`, and `pitch` are finite numbers. If a client omits `moveX` (or sends non-numeric types), `speed` becomes `NaN`. Because `NaN > 1.5` and `NaN > MAX_POSITION_DELTA` both evaluate to `false`, `p.position.x` and `p.position.z` become `NaN`!

**Expected Behavior:**
All numeric fields in `C2SPlayerInput` (`moveX`, `moveZ`, `yaw`, `pitch`) must be checked with `typeof v === "number" && Number.isFinite(v)`; malformed packets must be rejected before mutating player state.

**Actual Behavior:**
`p.position` becomes `{ x: NaN, y: 1.68, z: NaN }`. Every subsequent ray/cone check against that player in `handlePlayerFire` computes `dist = NaN` and `dot = NaN` (`dot > 0.95` is `false`), making the player **permanently invincible (god mode)** while broadcasting `{ x: null, y: 1.68, z: null }` to all room peers (corrupting remote Three.js `Vector3` interpolation).

**Root Cause:**
IEEE-754 `NaN` comparisons always return `false`, bypassing upper-bound `>` guards (`if (speed > 1.5)`).

**Reproduction Steps:**
1. Run `npx vitest run --config docs/audit/repro/vitest.audit.config.ts`.
2. See step 5 of `BUG-MP-GAMEPLAY` in `docs/audit/repro/server-and-systems.repro.ts`.

**Evidence:**
- `server/index.ts:513–529`: `if (speed > 1.5)` / `if (moveDist > MAX_POSITION_DELTA)` both pass when `speed` is `NaN`.
- Confirmed live: emitting `{ type: "player_input", yaw: 0, pitch: 0, ... }` (without `moveX`/`moveZ`) produced `nanUpd.updates.position.x === null` and caused a direct sniper shot to miss (`missNan.hit === false`).

**Impact:**
Trivial 1-packet god-mode cheat in multiplayer + client rendering corruption for other players in the room.

**Recommended Fix:**
Validate `Number.isFinite(data.moveX) && Number.isFinite(data.moveZ) && Number.isFinite(data.yaw) && Number.isFinite(data.pitch)` and clamp `pitch` to `[-1.45, 1.45]`. Use negated finite checks (`if (!(speed <= 1.5))`).

**Regression Test:**
Emit `player_input` payloads with `undefined`, `null`, `"abc"`, `Infinity`, and `NaN` fields; assert `p.position` remains finite and an error message is returned.

---

### Bug ID: BUG-010

**Title:** Broken Multiplayer Client Integration (`NetworkClient.myPlayerId` Null for Host, Client Never Enters `"active"` Round State, Reload Consumed Before Network Send, Spawn Positions Ignored)

**Severity:** Critical

**Confidence:** Confirmed

**Category:** Integration

**Location:**
- `src/game/net/client.ts` (`handleServerMessage`), lines 95–102
- `src/game/boot.ts` (`Game` constructor network callbacks, `fire`, `spawnRemotePlayer`, `handleActions`, `update`), lines 210–359, 630, 763–791, 828, 922–934

**Description:**
Five compounding client-side integration bugs prevent browser multiplayer from functioning properly:
1. **Host identity missing (`client.ts:95–97`):** `case "room_created"` invokes `onRoomCreated` without setting `this.playerId = msg.playerId` or `this.roomCode = msg.roomCode` (unlike `case "room_joined"` at lines 99–100). Thus for the host, `networkClient.myPlayerId` is `null` and `networkClient.isInRoom` is `false`.
2. **Client `RoundManager` stuck in `"menu"` (`boot.ts:248–250, 314–317`):** `onMatchStart` and `onRoundState` mutate private fields `this.roundManager["round"]` and `this.roundManager["roundTimer"]`, but **never update `this.roundManager["state"]` or `teamScores`**, nor pause `this.roundManager.update(dt)`! Locally, `stateName` stays `"menu"`, so `this.fire()` (`boot.ts:630`: `this.roundManager.stateName !== "active"`) **always aborts**, suppressing all local gunshots, muzzle flashes, tracers, recoil, and hitmarkers in multiplayer, while HUD team scores remain `0–0` forever.
3. **`reload` action consumed twice (`boot.ts:828` vs `930`):** `handleActions()` calls `this.input.consumeAction("KeyR")` (deleting `"KeyR"` from `actions`), and 102 lines later in the same `update()` call, `sendPlayerInput` passes `reload: this.input.consumeAction("KeyR")` — which **always evaluates to `false`**! Furthermore, `networkClient.onReloaded` is never registered in `boot.ts`, so server ammo never reloads once empty.
4. **Spawn positions ignored (`boot.ts:251–270, 773–790`):** `onMatchStart` never calls `setPlayerPosition()` for `this.myPlayerId` (leaving local player at solo spawn `(0, 1.68, 13.5)` while server places them at `(-17, 1.68, -13)` or `(16, 1.68, -12)`), and `spawnRemotePlayer` hardcodes `defaultPosition = { x: 0, y: 1.68, z: 0 }` instead of `player.position`.
5. **No multiplayer UI (`Home.tsx`, `boot.ts:579`):** No lobby/ready/start UI exists, `buy()` never calls `networkClient.purchase()`, and pressing `Space` on title screen starts a local bot match inside a multiplayer session.

**Expected Behavior:**
Host and joiner clients should record `playerId`/`roomCode`, synchronize round state and team scores from server broadcasts, spawn at authoritative coordinates, transmit `reload: true` when `R` is pressed, and render local/remote gunfire feedback.

**Actual Behavior:**
Host `networkClient.myPlayerId` is `null`, players start completely desynchronized from server coordinates, local guns produce zero audio/visual feedback, HUD scores stay `0–0`, and reloading never reaches the server.

**Root Cause:**
Incomplete, untested glue code between `NetworkClient`, `Game` (`boot.ts`), and `RoundManager` (existing socket tests bypassed `NetworkClient` and `boot.ts` entirely by writing a custom `TestClient` in `multiplayer.test.ts`).

**Reproduction Steps:**
1. Run `npx vitest run --config docs/audit/repro/vitest.audit.config.ts` (`BUG-NET-CLIENT-1` confirms `nc.myPlayerId === null` and `nc.isInRoom === false`).
2. Inspect `boot.ts:248–273, 314–317, 828, 930`.

**Evidence:**
- `src/game/net/client.ts:95–101`: `this.playerId` / `this.roomCode` missing from `case "room_created"`.
- `src/game/boot.ts:828 & 930`: duplicate `this.input.consumeAction("KeyR")` in single frame.

**Impact:**
Multiplayer mode is unusable in an actual browser without DevTools scripting, and desynchronized in coordinates, round state, scores, firing FX, and reloading even when scripted.

**Recommended Fix:**
Assign `this.playerId` and `this.roomCode` in `case "room_created"`; disable local `roundManager.update(dt)` and `botManager` when `this.networkMode === true`; add a dedicated `applyServerRoundState(state, round, timeLeft, scores)` method; capture `reloadRequested` once per frame before consuming; teleport local and remote players to `p.position` on `match_start`; wire `networkClient.onReloaded` and `networkClient.purchase()`.

**Regression Test:**
End-to-end Playwright test using real `NetworkClient` and `Game` instances verifying host `myPlayerId !== null`, matching client/server spawn positions, firing FX, reload over wire, and HUD score sync.

---

## High Findings (`BUG-011` – `BUG-022`)

### Bug ID: BUG-011

**Title:** Rapier Capsule Parameters Swapped (`radius` vs `halfHeight`) and `isPlayerGrounded()` Raycast Self-Intersects Player Collider Enabling Infinite Mid-Air Flight

**Severity:** High

**Confidence:** Confirmed

**Category:** Logic

**Location:**
- `src/game/systems/collision.ts` (`createPlayerCapsuleAsync`, `createPlayerCapsule`, `addCapsuleCollider`, `isPlayerGrounded`), lines 31, 51, 88–94, 127
- `src/game/boot.ts` (`update`), lines 909–911

**Description:**
1. **Swapped capsule arguments:** Rapier's `RAPIER.ColliderDesc.capsule(halfHeight, radius)` takes `halfHeight` first and `radius` second. `collision.ts:31, 51, 127` calls `RAPIER.ColliderDesc.capsule(radius, height)` = `capsule(0.38, 1.68)`, creating a capsule with **radius `1.68 m` (width `3.36 m` — wider than corridors!)** and total height `4.12 m` instead of radius `0.38 m` and total height `1.68 m`.
2. **Self-intersecting ground raycast:** `isPlayerGrounded()` (`collision.ts:88–94`) casts a downward ray starting at `playerCollider.translation()` (the exact interior center of the player's own collider!) with `solid = true` and **no collider/body exclusion filter**. `world.castRay(ray, 0.45, true)` immediately hits `playerCollider` itself at `timeOfImpact = 0`, returning `true` 100% of the time — even while free-falling in mid-air! Holding `Space` (`boot.ts:909`) sets `linvel.y = 6.5` every frame, flying upward infinitely like a jetpack.

**Expected Behavior:**
Player capsule should have `radius = 0.38 m` and total height `1.68 m` (`halfHeight = (1.68 - 2 * 0.38) / 2 = 0.46 m`), and `isPlayerGrounded()` must exclude `playerBody` / `playerCollider` so jumping only works when touching a floor/obstacle below the capsule's bottom hemisphere.

**Actual Behavior:**
Player collider is `3.36 m` wide × `4.12 m` tall, and holding `Space` in mid-air flies continuously upward (`y = -1.81 m → +0.52 m` in 450 ms in empty void).

**Root Cause:**
Misread `@dimforge/rapier3d-compat` API signature `ColliderDesc.capsule(halfHeight, radius)` and `World.castRay(..., filterFlags, filterGroups, filterExcludeCollider, filterExcludeRigidBody)`.

**Reproduction Steps:**
1. Run `node docs/audit/repro/browser-physics-and-ui.mjs`.
2. Check `midAirJetpack`: `{ yBeforeJump: -1.8055, yAfterJump: 0.5232, climbedInMidAir: true }`.

**Evidence:**
- `src/game/systems/collision.ts:31`: `RAPIER.ColliderDesc.capsule(radius, height)`
- `src/game/systems/collision.ts:91–93`:
  ```ts
  const pos = playerCollider.translation();
  const ray = new RAPIER.Ray(new RAPIER.Vector3(pos.x, pos.y, pos.z), new RAPIER.Vector3(0, -1, 0));
  const hit = world.castRay(ray, 0.45, true); // hits playerCollider at toi=0!
  ```

**Impact:**
Once ground/wall colliders are added (`BUG-002`), the 3.36m-wide capsule will get stuck on doorways/crates and the player can still fly infinitely over the entire map by holding `Space`.

**Recommended Fix:**
Compute `const halfHeight = Math.max(0.05, (height - 2 * radius) / 2)` and call `RAPIER.ColliderDesc.capsule(halfHeight, radius)`. In `isPlayerGrounded()`, start the ray near the capsule bottom and pass `playerCollider` / `playerBody` as `filterExcludeCollider` / `filterExcludeRigidBody` to `world.castRay(...)`, using `consumeAction("Space")` or ground-contact normals.

**Regression Test:**
Assert `playerCollider.radius() === 0.38`, `isPlayerGrounded() === false` when spawned at `y = 10`, and holding `Space` after a jump peaks at `y <= initialY + v0²/(2g) + 0.1` instead of climbing indefinitely.

---

### Bug ID: BUG-012

**Title:** `RoundManager` State Machine Defects: 75-Second Freeze Phase on Natural Buy Expiry, Round 2 Completely Skipped (`1 → 3`), and `winScore = 3` Prevents Majority Win

**Severity:** High

**Confidence:** Confirmed

**Category:** Logic

**Location:**
- `src/game/systems/round.ts` (`update`, `nextRound`), lines 115–128, 162–166, 218–237
- `src/game/boot.ts` (`RoundManager` config), lines 154–156

**Description:**
Three distinct logic bugs exist in `RoundManager` and its configuration:
1. **75s freeze bug (`round.ts:117–119`):** When `buyTimer` expires naturally, `update()` transitions to `"freeze"` and sets `this.roundTimer = this.config.roundTime` (**75s**) instead of `this.config.freezeTime` (**3s**; compare `startRound()` line 172 which correctly uses `this.config.freezeTime`).
2. **Round 2 skipped (`round.ts:162–165, 223–236`):** At the end of Round 1, `nextRound()` increments `this.round` from `1` to `2`, sees `!this.sideSwitched && 2 % 2 === 0`, sets `this.sideSwitched = true`, and transitions to `"sideSwitch"` for 8s. When `"sideSwitch"` finishes (line 164), `update()` calls `this.nextRound()` **again**, which increments `this.round` from `2` to **`3`** before entering `"buy"`! Round 2 is never played in a 3-round match!
3. **Broken majority formula (`boot.ts:155`):** `winScore: Math.ceil(GAME.MAX_ROUNDS / 2) + 1` evaluates to `Math.ceil(1.5) + 1 = 3` (instead of `Math.floor(3 / 2) + 1 = 2`). Combined with the Round 2 skip (only 2 rounds are ever played: Round 1 and Round 3!), `scores.attackers` can reach at most `2`, so `RoundManager.winner` is **always `null`**.

**Expected Behavior:**
1. Natural buy expiry sets `this.roundTimer = this.config.freezeTime` (`3s`).
2. Completing `"sideSwitch"` transitions directly to `"buy"` for the current `this.round` without calling `nextRound()` to increment `this.round` a second time.
3. Best-of-3 `winScore` is `Math.floor(GAME.MAX_ROUNDS / 2) + 1 = 2`.

**Actual Behavior:**
Freeze lasts 75s when buy timer expires, Round 2 is completely skipped (`Round 1 → sideSwitch → Round 3`), and a 2–0 lead does not clinch the match early.

**Root Cause:**
Copy-paste assignment `this.roundTimer = this.config.roundTime` at `round.ts:119`, re-entrant `this.nextRound()` call after `"sideSwitch"` at `round.ts:164`, and `Math.ceil` instead of `Math.floor` at `boot.ts:155`.

**Reproduction Steps:**
1. Run `npx vitest run --config docs/audit/repro/vitest.audit.config.ts` (`BUG-RND-1`, `BUG-RND-2`, `BUG-RND-3`).
2. Run `node docs/audit/repro/browser-physics-and-ui.mjs` (`round2SkippedAndEconomy.round === 3`).

**Evidence:**
- `src/game/systems/round.ts:118–119`: `this.transition("freeze"); this.roundTimer = this.config.roundTime;`
- `src/game/systems/round.ts:162–165` + `223–231`: `nextRound()` called before *and* after `"sideSwitch"`.
- Live browser probe confirmed `round: 3` immediately after Round 1 ended.

**Impact:**
A advertised 3-round match ("ثلاث جولات", `الجولة 1 / 3`) only ever plays 2 rounds (Round 1 and Round 3), and letting the buy clock expire stalls the game in a 75-second freeze.

**Recommended Fix:**
Set `this.roundTimer = this.config.freezeTime` in `round.ts:119`; transition `"sideSwitch"` directly to `"buy"` (`this.transition("buy"); this.buyTimer = this.config.buyTime;`) instead of calling `this.nextRound()`; change `winScore` in `boot.ts:155` to `Math.floor(GAME.MAX_ROUNDS / 2) + 1`.

**Regression Test:**
Step `RoundManager({ maxRounds: 3, winScore: 2 })` through full realistic timers (`20s`, `3s`, `75s`, `8s`) and assert rounds execute sequentially `1 → 2 → 3` with a `3s` freeze phase.

---

### Bug ID: BUG-013

**Title:** Single-Player Economy & Loadout Broken: Purchased Armor Wiped on Round Start, Spent Credits Refunded on Next Kill, Round Rewards Never Granted, Weapon Desync on Round Start, and Misleading Buy UI

**Severity:** High

**Confidence:** Confirmed

**Category:** Logic

**Location:**
- `src/game/boot.ts` (`onRoundEnded` lines 487–489; `beginRound` lines 507–510; `resetPlayerState` lines 530–540; `buy` lines 579–592; `updateBuyUI` lines 594–605; `onBotKilled` lines 745–750)
- `src/pages/Home.tsx`, lines 68–70

**Description:**
Five interconnected bugs break the single-player round economy and buy menu:
1. **Purchased armor immediately wiped & permanently locked out:** Buying Armor (`$650`) on `#buy-screen` sets `this.armor = 50` and marks `weaponSystem.equipment.armor.owned = true`. Clicking `#next-round-btn` calls `beginRound()` → `resetPlayerState()` (`boot.ts:536`), which **resets `this.armor = 0`**, destroying the newly purchased armor before the round starts! Worse, because `weaponSystem.resetRound()` is never called, `armor.owned` stays `true`, so `purchaseEquipment("armor")` returns `success: false` for the rest of the match!
2. **All purchases refunded on next bot kill:** `buy()` (`boot.ts:583–588`) subtracts item cost from `this.credits` but **never deducts from `this.economy` (`EconomyManager`)**. On the very next bot kill (`onBotKilled`, lines 748–749), `this.economy.rewardKill("attackers"); this.credits = this.economy.getCredits("attackers");` overwrites `this.credits` with `EconomyManager`'s unreduced balance, **refunding 100% of all spent credits**!
3. **Round win/loss rewards never granted:** `GAME.WIN_REWARD` (`$1400`) and `GAME.LOSS_REWARD` (`$900`) are passed to `EconomyManager` at line 159, but `rewardRoundWin` / `rewardRoundLoss` are **never called** in `onRoundEnded`. Thus even acing all 4 Round-1 bots yields `$800 + 4×$150 = $1,400` — still `$100` short of buying the `$1,500` Rifle!
4. **Weapon state desync on `beginRound()`:** Purchasing Rifle/Sniper equips it in `this.weaponSystem` (without updating 3D `weaponModels` visibility!), and then `beginRound()` → `resetPlayerState()` resets `this.currentWeapon = "pistol"` without calling `this.weaponSystem.equip("pistol")` — causing `fire()` to fire Pistol stats while `updateUI()` / `consumeAmmo()` read Rifle's `30/90` magazine (`SP-9  30 / 90`)!
5. **Misleading Buy UI (`Home.tsx:68–69`, `boot.ts:594–605`):** `Home.tsx` hardcodes Rifle footer as `"مملوك / تجهيز"` ("Owned / Equip") and Sniper as `"$1,200"`, while `updateBuyUI()` updates **only** Sniper (`$2400`) and Armor — leaving Rifle permanently labeled `"مملوك"` ("Owned") and enabled even when unowned and unaffordable!

**Expected Behavior:**
Round win/loss rewards are credited at round end; `EconomyManager` is the single source of truth for purchases and rewards; armor and purchased weapons survive into the round they were bought for; `weaponSystem.resetRound()` refills magazines and resets per-round equipment caps; Buy UI accurately displays ownership and cost for all items.

**Actual Behavior:**
Buying armor wastes `$650` for `0` in-round armor and locks out future armor purchases, killing a bot refunds all spent money, round rewards never trigger, weapon HUD/stats desynchronize, and the Rifle button lies about ownership.

**Root Cause:**
Dual unsynchronized credit variables (`this.credits` vs `this.economy`), `resetPlayerState()` blindly resetting `armor` and `currentWeapon` after the buy phase instead of only on death/match reset, and incomplete DOM updates in `updateBuyUI()`.

**Reproduction Steps:**
1. Run `node docs/audit/repro/browser-physics-and-ui.mjs`.
2. Inspect `round2SkippedAndEconomy` and `armorWipedAndPurchaseRefunded` in output JSON.

**Evidence:**
- Browser probe output:
  ```json
  "round2SkippedAndEconomy": { "round": 3, "credits": 1400, "rifleBadge": "مملوك", "rifleDisabled": false },
  "armorWipedAndPurchaseRefunded": {
    "armorAfterBuy": 50,
    "creditsAfterBuy": 750,
    "armorAfterStartingRound": 0,
    "expectedCreditsAfter7Kills": 1800,
    "actualCreditsAfter7Kills": 2450,
    "refundedSpentCredits": 650
  }
  ```

**Impact:**
Completely breaks the tactical shooter progression loop ("اقتصاد جولات" — round economy) advertised on the title screen.

**Recommended Fix:**
Route all credit reads/writes through `EconomyManager`; award `rewardRoundWin`/`rewardRoundLoss` in `onRoundEnded`; remove `this.armor = 0` and `this.currentWeapon = "pistol"` from `resetPlayerState()` (reset loadout only on death or match start, and sync `weaponModels` visibility in `buy()`); call `this.weaponSystem.resetRound()` on each new buy phase; update `[data-buy="rifle"]` state in `updateBuyUI()`.

**Regression Test:**
Automated test purchasing Armor + Rifle in buy phase, starting the round, asserting `armor === 50`, `currentWeapon === "rifle"`, 3D rifle model visible, and killing 1 bot increases credits by exactly `$150` without refunding prior purchases.

---

### Bug ID: BUG-014

**Title:** Bot AI Bypasses Walls/LOS, Deals 100% Hit Damage Using Player's Weapon Range, Moves at `dt × 0.016`, Reloads in 0ms With Infinite Ammo, and Duplicate Round IDs (`100..103`) Make Round-2/3 Bots Invincible

**Severity:** High

**Confidence:** Confirmed

**Category:** Logic

**Location:**
- `src/game/ai/bot.ts` (`BotController`, `BotManager`), lines 62–63, 98, 162–179, 213–236, 295–319, 357–367, 425–430
- `src/game/boot.ts` (`spawnBotsForRound`, `onBotFire`), lines 517–528, 732–743

**Description:**
Six severe AI and combat defects exist between `src/game/ai/bot.ts` and `src/game/boot.ts`:
1. **Duplicate Bot IDs make Round-2/3 bots immortal (`boot.ts:526` + `bot.ts:425–429`):** `spawnBotsForRound()` spawns bots with IDs `100, 101, ...` without calling `botManager.dispose()` between rounds (or on pause-menu restart). Dead Round-1 bots remain at the front of `this.bots`. In Round 2/3, shooting live bot `100` calls `this.bots.find(b => b.id === 100)`, which returns the **dead Round-1 bot** (`!bot.isAlive`), immediately returning `false` — making bots `100..103` **100% immune to damage**! Dead bot meshes also remain `visible = true` forever (`bot.ts:176–179`), acting as bullet shields.
2. **Bot perception ignores walls (`bot.ts:62–63, 213–236`):** `this.world` and `this.raycaster` on `BotController` are never read (`TS6133`). `perceive()` checks only `dist < 40 && inFov`, detecting and engaging the player straight through solid walls.
3. **100% guaranteed bot accuracy & wrong weapon range (`boot.ts:732–743`):** `BotController.updateEngaging()` rolls `const hit = this.rng() < accuracy` to jitter `to`, then calls `onBotFire(id, from, to, accuracy)`. `boot.ts:onBotFire` **completely ignores `to` and `accuracy`**, checks `if (dist > this.weaponSystem.getCurrentSpec().range)` (**using the player's equipped weapon range instead of the bot's!**), and if `lineOfSight(from, eye)` is clear, deals full `WEAPONS.rifle.damage` (`34`) **on 100% of shots** (~340 DPS)!
4. **Movement scaled by `dt * 0.016` and ignores walls (`bot.ts:249, 357–366`):** Callers pass `dt * 0.5` as `speed` into `moveTowards(target, speed)`, which then multiplies by `0.016` **again** (`position.addScaledVector(velocity, 0.016)`), moving bots at **0.036 cm/s** instead of `4.5 m/s` (`config.speed` is never used!), without calling `world.moveCircle`.
5. **0ms reload & infinite reserve (`bot.ts:98, 310, 314–319`):** `this.reloadTimer` is never set when entering `"reloading"` (and is decremented below `0` every frame), so `if (this.reloadTimer <= 0)` triggers on the immediate next frame without consuming `this.reserve`.

**Expected Behavior:**
Previous round's bots are disposed before spawning new bots; dead bots hide/remove their meshes; bots check `world.lineOfSight` in `perceive()`, move at `config.speed * dt` using `world.moveCircle`, wait `weaponSpec.reload` seconds to reload from `reserve`, and only damage the player when their accuracy roll (`hit`) succeeds within the **bot's** weapon range.

**Actual Behavior:**
Bots detect through walls, barely move (`dt * 0.016`), never pause to reload, deal 100% guaranteed rifle hits gated by the player's own weapon range, leave corpse meshes standing upright, and become completely unkillable in Rounds 2/3 (`IDs 100..103`).

**Root Cause:**
Disconnected half-wired integration between `BotController` (`ai/bot.ts`) and `Game` (`boot.ts`), plus missing `botManager.dispose()` before `spawnBotsForRound()`.

**Reproduction Steps:**
1. Run `npx vitest run --config docs/audit/repro/vitest.audit.config.ts`.
2. See `BUG-BOT-1..3` in `docs/audit/repro/server-and-systems.repro.ts` (proves perception through a 2.8m wall and `bm.damageBot(100, 999, true) === false` on Round-2 bot `100`).

**Evidence:**
- `tsc --noUnusedLocals`: `src/game/ai/bot.ts(62,20): 'world' is declared but its value is never read`, `'raycaster'`, `'reserve'`.
- `src/game/boot.ts:739–742`: `if (dist > this.weaponSystem.getCurrentSpec().range) return; if (this.world.lineOfSight(...)) this.damagePlayer(WEAPONS.rifle.damage);`
- `src/game/ai/bot.ts:426–427`: `const bot = this.bots.find(b => b.id === botId); if (!bot || !bot.isAlive) return false;`

**Impact:**
Round 2/3 cannot be won by elimination because 4 of the 6–7 bots are immortal; Round 1 combat balance is broken (340 DPS laser bots once LOS opens).

**Recommended Fix:**
Call `this.botManager.dispose()` at the start of `spawnBotsForRound()` and `beginMatch()`; hide dead bot groups when `dying <= 0` and exclude dead bots from raycast targets; pass `hit: boolean` and `botWeaponSpec` into `onBotFire`; check `world.lineOfSight` inside `perceive()`; fix `moveTowards` to use `this.config.speed * dt` with `this.world.moveCircle`; initialize `this.reloadTimer = this.weaponSpec.reload` on entering `"reloading"`.

**Regression Test:**
Unit test spawning Round 1 bots, killing them, calling `spawnBotsForRound()` for Round 2, and asserting every Round-2 bot takes fatal damage; plus wall-blocked perception test asserting `fired === 0`.

---

### Bug ID: BUG-015

**Title:** Server Movement Vector Math Contradicts Client Coordinate Frame (Reversed Forward, Broken Strafe) and Rejects All Diagonal (`W+A`/`W+D`) Input Packets

**Severity:** High

**Confidence:** Confirmed

**Category:** Logic

**Location:**
- `server/index.ts` (`handlePlayerInput`), lines 509–531
- `src/game/input.ts` (`recomputeAxes`), lines 148–149
- `src/game/boot.ts` (`update`), lines 890–900, 922–934

**Description:**
1. **Diagonal input rejection:** `Input` sets `moveX = ±1` and `moveZ = ±1` independently when holding diagonal keys (`W+D`, `W+A`, `S+D`, `S+A`), and `boot.ts:924–925` sends raw `moveX, moveZ` to the server. `server/index.ts:513–516` computes Manhattan norm `speed = Math.abs(data.moveX) + Math.abs(data.moveZ)` (`2.0` on diagonals) and rejects `if (speed > 1.5)` with `S2CError("Invalid movement")` — **returning early before `handlePlayerFire`, `handlePlayerReload`, and `switchWeapon`**!
2. **Broken directional trigonometry:** Client forward is `(-sin(yaw), -cos(yaw))` and right is `(cos(yaw), -sin(yaw))` (`boot.ts:893–898`). Server (`server/index.ts:525–527`) computes:
   ```ts
   const dx = Math.sin(angle) * data.moveX * moveDist;
   const dz = Math.cos(angle) * data.moveZ * moveDist;
   ```
   - At `yaw = 0`: pressing **W** (`moveZ = 1`) moves client **-Z**, while server moves **+Z** (180° opposite!); pressing **D** (`moveX = 1`) moves client **+X**, while server computes `dx = sin(0)*1 = 0, dz = 0` (**zero movement!**).
   - At `yaw = π/2`: pressing **W** (`moveZ = 1, moveX = 0`) gives `dx = 0, dz = cos(π/2) = 0` (**cannot walk forward when facing East/West!**).
3. **Idle-then-move rejection:** If a player stands still for `> 1.85s` (`dt > 1.85s`), their next movement input computes `moveDist = 5.4 * dt * 1.0 > 10` (`MAX_POSITION_DELTA`), rejecting valid movement with `"Movement too fast"`.

**Expected Behavior:**
Server must clamp `dt` (e.g. `Math.min(dt, 0.1)`), normalize `(moveX, moveZ)` via `Math.hypot(moveX, moveZ)` (accepting `[-1, 1]` per axis), and use the exact same basis vectors `fx = -Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw)` as the client and `handlePlayerFire`.

**Actual Behavior:**
Diagonal movement drops 100% of input/fire/reload packets and floods the socket with 60 error messages/sec; cardinal movement moves the server avatar backward or not at all depending on `yaw`.

**Root Cause:**
Incorrect trigonometry (`sin(yaw)*moveX` instead of `cos(yaw)*moveX - sin(yaw)*moveZ`), L1 Manhattan norm check `> 1.5` on unnormalized `[-1, 1]²` axes, and unbounded `dt = (now - p.lastInputTime) / 1000`.

**Reproduction Steps:**
1. Run `npx vitest run --config docs/audit/repro/vitest.audit.config.ts`.
2. See `BUG-NET-MOVE` (`logic.repro.ts`) and step 1 of `BUG-MP-GAMEPLAY` (`server-and-systems.repro.ts`).

**Evidence:**
- `server/index.ts:513–529` vs `src/game/boot.ts:893–898` and `server/index.ts:573` (`handlePlayerFire` uses `-Math.sin(yaw), -Math.cos(yaw)` — contradicting line 526!).

**Impact:**
Multiplayer player positions on the server diverge wildly from client movement in every direction and completely freeze whenever a player presses two WASD keys simultaneously.

**Recommended Fix:**
Validate `Math.abs(moveX) <= 1 && Math.abs(moveZ) <= 1`; compute `const mag = Math.hypot(moveX, moveZ); const nx = mag > 1 ? moveX / mag : moveX; const nz = mag > 1 ? moveZ / mag : moveZ;`; clamp `dt = Math.min(0.1, Math.max(0, (now - p.lastInputTime) / 1000))`; update `dx = (Math.cos(yaw) * nx - Math.sin(yaw) * nz) * SERVER_MOVE_SPEED * dt` and `dz = (-Math.sin(yaw) * nx - Math.cos(yaw) * nz) * SERVER_MOVE_SPEED * dt`, then resolve against `MAP_BLOCKS` AABBs.

**Regression Test:**
Test client and server displacement vectors across 8 compass angles (`yaw = k * π/4`) for `W`, `A`, `S`, `D`, and `W+D`, asserting identical sign and magnitude within `1e-5`.

---

### Bug ID: BUG-016

**Title:** Server Combat Validation Allows Wallbangs & Buy/Freeze-Phase Kills, Makes Level-Ground Headshots Impossible (`toTarget.y = -0.82`), Double-Multiplies Headshot Damage, and Misses Horizontal Point-Blank Shots (`< 2.49m`)

**Severity:** High

**Confidence:** Confirmed

**Category:** Logic

**Location:**
- `server/index.ts` (`handlePlayerInput`, `handlePlayerFire`), lines 504, 539–541, 572–597
- `src/game/systems/damage.ts` (`calculateDamage`), lines 46–48, 61

**Description:**
Five server combat validation bugs distort multiplayer gunfights:
1. **Buy & Freeze phase kills (`server/index.ts:504, 539`):** `handlePlayerInput` only checks `room.status === "in_progress"`, never `room.roundState === "active"`. Players can move and kill opponents during the 20s `"buy"` phase, 3s `"freeze"` phase, and `"ending"` phase.
2. **100% map wallbang (`server/index.ts:581–593`):** `handlePlayerFire` never checks `MAP_BLOCKS` obstacles; bullets hit enemies across the entire arena straight through solid walls.
3. **Headshots mathematically impossible (`server/index.ts:175, 572, 585, 591`):** Players spawn with `position.y = 1.68` (`PLAYER_HEIGHT`), and `jump` is ignored on the server. `origin.y = shooter.position.y + 1.62 = 3.30`, while target center is `other.position.y + 0.8 = 2.48`. Thus `toTarget.y = 2.48 - 3.30 = -0.82`, so `headshot = toTarget.y > 0` (line 591) is **always `false`**!
4. **Point-blank horizontal misses & long-range 36° auto-aim cone (`server/index.ts:588`):** Because `toTarget.y = -0.82`, aiming horizontally (`pitch = 0`) at any target closer than `2.49 m` yields `dot = d / hypot(d, -0.82) < 0.95` — **causing 100% of horizontal knife (`range = 1.8m`) and point-blank gun shots to miss**! Conversely, at `50 m` distance, `dot > 0.95` ($\pm 18.2^\circ$) registers a hit when aiming **16 meters off-target**!
5. **Double headshot multiplier (`server/index.ts:596–597` + `damage.ts:47, 61`):** If `headshot` were ever `true`, line 596 selects `dmg = spec.headDamage` (e.g. Pistol `110`, already ~3× torso `36`) and passes `"head"` to `calculateDamage`, which multiplies by `headMultiplier = 2.0` **a second time** (`220` pistol headshot, `360` sniper headshot).

**Expected Behavior:**
Firing is blocked outside `roundState === "active"`; rays test `MAP_BLOCKS` AABBs before player hitboxes (cylinder/capsule + head sphere in consistent ground-origin coordinates); `calculateDamage` either receives `spec.damage` with `"head"` multiplier or `spec.headDamage` with `1.0` multiplier (not both).

**Actual Behavior:**
Players shoot through every wall during the buy phase, headshots can never occur, knives cannot hit horizontally, and long-range shots hit within a 36.4° cone.

**Root Cause:**
Mixed foot-origin vs eye-origin `position.y` conventions (`y = 1.68` + `1.62`), crude `dot > 0.95` cone check instead of ray-capsule/ray-sphere intersection, missing `MAP_BLOCKS` ray-box check, and missing `roundState === "active"` guard.

**Reproduction Steps:**
1. Run `npx vitest run --config docs/audit/repro/vitest.audit.config.ts`.
2. See `BUG-DMG-2`, `BUG-SRV-HEADSHOT` (`logic.repro.ts`) and step 3 of `BUG-MP-GAMEPLAY` (`server-and-systems.repro.ts`).

**Evidence:**
- `server/index.ts:572, 585, 591`: `origin.y = 3.30`, `toTarget.y = -0.82`, `headshot = toTarget.y > 0` (`false`).
- `BUG-MP-GAMEPLAY`: Player A at `(-17, -13)` shot Player B at `(16, -12)` during `"buy"` phase right through interior walls.

**Impact:**
Invalidates competitive fairness and weapon balance in multiplayer.

**Recommended Fix:**
Store `position.y = 0` (foot level) consistently; test ray against `MAP_BLOCKS` AABBs (`slab` method) first, then ray-sphere (`head` at `y + 1.55, r = 0.23`) and ray-capsule (`body` `y + 0.3..1.35, r = 0.35`); restrict `fire` and movement to `room.roundState === "active"`; pass `spec.headDamage` with multiplier `1.0` (or `spec.damage` with region multiplier).

**Regression Test:**
Test (a) firing during `"buy"`/`"freeze"` emits no `shoot_validated`, (b) firing across a `MAP_BLOCKS` wall misses, (c) aiming at head height (`pitch > 0` at `y = 1.55`) produces `headshot: true` with exact `spec.headDamage`, and (d) horizontal knife at `1.2m` hits.

---

### Bug ID: BUG-017

**Title:** Missing Server Boundary Validation, Global Room Code Disclosure (`broadcastRoomList`), Arbitrary `set_team` / `maxPlayers` Acceptance, and Wildcard CORS With Credentials

**Severity:** High

**Confidence:** Confirmed

**Category:** Security

**Location:**
- `server/index.ts` (`io` CORS config lines 31–36; `broadcastRoomList` lines 149–152; `handleCreateRoom` lines 267–340; `handleSetReady` lines 440–452; `handleSetTeam` lines 454–477)

**Description:**
1. **Global room-code disclosure (`broadcastRoomList`, line 151):** Every room creation, join, or leave calls `io.emit("message", { type: "room_list", rooms })`, broadcasting every active room's `roomCode` and `hostId` (`socket.id`) to **every connected socket on the server**, defeating private 6-character invite codes (`generateRoomCode()` also uses `Math.random()` rather than `crypto.randomInt`).
2. **Arbitrary `set_team` bypass (`handleSetTeam`, lines 465–474):** `data.team` is never validated against `"attackers" | "defenders"`. Sending `{ type: "set_team", team: "spectator" }` computes `counts["spectator"] === undefined`; `undefined > otherCount + 1` is `false`, assigning `p.team = "spectator"`.
3. **Unbounded/zero `maxPlayers` & string lengths (`handleCreateRoom`, lines 285–303):** `maxPlayers: data.maxPlayers ?? 10` accepts `0`, `-1`, `1` (creating permanently unstartable rooms since `start_match` requires 2 ready players), `NaN` (`players.size >= NaN` is `false`, allowing unlimited joiners), or `1_000_000`. `roomName` and `playerName` have no type checks or length caps (a client can send a multi-megabyte string, amplified across all connected sockets via `broadcastRoomList()`).
4. **Misconfigured CORS (`lines 31–36`):** `origin: process.env.CLIENT_ORIGIN || "*"` paired with `credentials: true` emits `Access-Control-Allow-Origin: *` alongside `Access-Control-Allow-Credentials: true` (violating CORS spec for credentialed XHR polling and permitting cross-origin WebSocket connections from any webpage to `localhost:3001`).
5. **No per-socket message rate limiting or `maxHttpBufferSize` cap** (Socket.IO defaults to 1 MB per packet with unlimited packets/sec).

**Expected Behavior:**
Schema-validate every incoming payload (type, finite bounds `2 <= maxPlayers <= 10`, string length `<= 32`, `team` in `["attackers", "defenders"]`, `ready` boolean); omit secret `roomCode` from public `room_list` (or introduce explicit `isPublic` flag); use `crypto.randomInt` for room codes; configure explicit allowed `CLIENT_ORIGIN` list; enforce per-socket rate limiting and small `maxHttpBufferSize` (e.g. `16 KB`).

**Actual Behavior:**
All room codes leak globally, invalid teams and `maxPlayers: 0/NaN` are accepted, megabyte names amplify across all clients, and CORS headers combine `*` with `credentials: true`.

**Root Cause:**
Complete absence of runtime input validation and access-control scoping at the Socket.IO boundary.

**Reproduction Steps:**
1. Run `npx vitest run --config docs/audit/repro/vitest.audit.config.ts`.
2. See `SEC-INFO-1`, `SEC-VALID-1`, and `SEC-CORS-1` in `docs/audit/repro/server-and-systems.repro.ts`.

**Evidence:**
- `SEC-INFO-1`: unjoined `spy` socket received `SecretLobby`'s 6-char `roomCode` immediately on creation.
- `SEC-VALID-1`: `maxPlayers: 0` blocked 2nd player with `"Room is full"`, and `set_team: "spectator"` set `players[0].team === "spectator"`.
- `SEC-CORS-1`: `Access-Control-Allow-Credentials: true` returned alongside wildcard origin for `Origin: https://evil.example`.

**Impact:**
Griefing/sniping of any room, server memory/bandwidth amplification, broken lobby invariants, and cross-origin local server abuse.

**Recommended Fix:**
Add a strict runtime validator (e.g. Zod or handwritten type guards) for every `C2S*` message, cap `maxHttpBufferSize: 16384`, add token-bucket rate limiting per socket, use `crypto.randomInt` for room codes, and stop broadcasting `roomCode` globally.

**Regression Test:**
Automated fuzz test sending out-of-range `maxPlayers` (`-1, 0, 1, 999, NaN`), oversized strings (`100 KB`), invalid `team` values, and asserting an unjoined socket cannot read private `roomCode`s.

---

### Bug ID: BUG-018

**Title:** 8 Known Dependency Security Vulnerabilities (2 Critical, 5 High, 1 Moderate), Including Remote DoS CVEs in Production `socket.io` Stack (`engine.io` & `ws`)

**Severity:** High

**Confidence:** Confirmed

**Category:** Security

**Location:**
- `package.json` & `package-lock.json`
- Production runtime: `node_modules/engine.io` (`6.6.5`), `node_modules/ws` (`8.18.0`), `socket.io-client`, `socket.io-adapter`
- Dev/test runtime: `vitest` (`3.2.4`), `tinypool` (`<= 2.1.1`), `@vitest/mocker`

**Description:**
Running `npm audit --json` against the committed `package-lock.json` reveals **8 vulnerable packages**:
- **Production Server (`High`, CVSS 7.5):**
  1. `engine.io < 6.6.12` (`GHSA-v775-f652-7rv6`, `CWE-248`): Unhandled upgrade error crashes the Socket.IO / Engine.IO server process (Remote DoS).
  2. `ws >= 8.0.0 < 8.23.0` (`GHSA-37g9-w4hg-h9qr`, `CWE-400`/`CWE-770`): Memory exhaustion DoS via unbounded automatic pong responses.
- **Dev / Test Tooling (`Critical` & `Moderate`):**
  3. `tinypool < 2.1.2` (`GHSA-5gmw-xhrv-c9v3`, `GHSA-85c8-ppgw-ccpr` — **Critical**): Prototype pollution gadget in worker options leading to RCE.
  4. `vitest` / `@vitest/mocker < 4.1.12` (`GHSA-82fw-gwwq-j7x9`, `GHSA-qxg6-89mg-rqv8` — **Moderate**): Path traversal arbitrary file read & code injection via unauthenticated manual mock registration.

**Expected Behavior:**
Production WebSocket transport dependencies (`engine.io`, `ws`, `socket.io`) and test runners must be patched to versions free of known remote DoS / RCE advisories (`0` High/Critical `npm audit` findings).

**Actual Behavior:**
`npm audit` exits with code 1 reporting `2 critical, 5 high, 1 moderate` vulnerabilities.

**Root Cause:**
Pinned transitive versions in `package-lock.json` (`engine.io` `< 6.6.12`, `ws` `< 8.23.0`, `vitest` `3.2.x`).

**Reproduction Steps:**
1. Run `npm audit --json`.

**Evidence:**
- Full `npm audit --json` output recorded in `docs/audit/EXECUTION_RESULTS.md` (`metadata.vulnerabilities: { moderate: 1, high: 5, critical: 2, total: 8 }`).

**Impact:**
Unauthenticated network attackers can crash or exhaust memory on `server/index.ts` at the WebSocket/Engine.IO protocol layer even if application-level bugs (`BUG-001`, `BUG-007`) are fixed.

**Recommended Fix:**
Update `socket.io` / `socket.io-client` so transitive `engine.io >= 6.6.12` and `ws >= 8.23.0` resolve cleanly (`npm audit fix`), and upgrade `vitest` to a patched release (`>= 4.1.12` / `5.x`) in a dedicated dependency maintenance commit.

**Regression Test:**
Add `npm audit --omit=dev --audit-level=moderate` (and full `npm audit --audit-level=high`) to CI checks.

---

### Bug ID: BUG-019

**Title:** Multiplayer Server Port Mismatch (`Home.tsx` Defaults to `31337` While `server/index.ts` Listens on `3001`) Breaks Default `?mp=1` Flow

**Severity:** High

**Confidence:** Confirmed

**Category:** Integration

**Location:**
- `src/pages/Home.tsx`, line 12
- `server/index.ts`, line 22
- `package.json` (`dev:server`, `dev:all`), lines 8–9

**Description:**
`server/index.ts:22` defaults `PORT = Number(process.env.PORT || 3001)` (`npm run dev:all` starts Vite on `3000` and `server/index.ts` on `3001`). However, `src/pages/Home.tsx:12` defaults `serverUrl` to `params.get("server") || "http://localhost:31337"` (hardcoding the port from `multiplayer.test.ts`!).

**Expected Behavior:**
Opening `http://localhost:3000/?mp=1` while `npm run dev:all` is running should connect directly to the local multiplayer server on port `3001` (or via a Vite `/socket.io` proxy / `VITE_SERVER_URL` env var).

**Actual Behavior:**
`?mp=1` repeatedly fails with `connect_error` (`ECONNREFUSED` on `localhost:31337`) unless the user manually appends `&server=http://localhost:3001`.

**Root Cause:**
Test port `31337` leaked into application UI code in `src/pages/Home.tsx:12`.

**Reproduction Steps:**
1. Inspect `src/pages/Home.tsx:12` (`"http://localhost:31337"`) vs `server/index.ts:22` (`3001`).
2. Start `npm run dev:all` and navigate to `http://localhost:3000/?mp=1`.

**Evidence:**
- `src/pages/Home.tsx:12`: `serverUrl: params.get("server") || "http://localhost:31337"`
- `server/index.ts:22`: `const PORT = Number(process.env.PORT || 3001);`

**Impact:**
Default multiplayer entry point fails 100% of the time in development and production unless undocumented query parameters are supplied; additionally `http://localhost:...` hardcoding fails on LAN/remote deployments.

**Recommended Fix:**
Default to `import.meta.env.VITE_MP_SERVER_URL || `${window.location.protocol}//${window.location.hostname}:3001`` in dev (or same-origin `/` behind a reverse proxy / Vite `server.proxy["/socket.io"]`).

**Regression Test:**
Mount `Home` with `?mp=1` (no `server` param) against the default `dev:server` and assert Socket.IO connects cleanly.

---

### Bug ID: BUG-020

**Title:** Playwright E2E Suite (`tests/multiplayer.e2e.ts`) Fails 100% Due to 4 Compounding Infrastructure, Syntax, and Protocol Errors

**Severity:** High

**Confidence:** Confirmed

**Category:** Infrastructure

**Location:**
- `playwright.config.ts`, line 17
- `tests/multiplayer.e2e.ts`, lines 10, 34, 37–39, 48, 51, 60–68, 79, 85, 90–95

**Description:**
The Playwright E2E suite fails completely for four independent reasons:
1. **Windows `webServer` startup failure (`playwright.config.ts:17`):** `command: "bash -c 'PORT=31339 npx tsx server/index.ts'"` invokes `bash` (WSL stub on Windows without WSL distros), failing immediately with `Error: Process from config.webServer was not able to start. Exit code: 1`.
2. **TypeScript syntax passed as raw JS strings to `page.evaluate` (`tests/multiplayer.e2e.ts:34, 37, 39, ...`):** `waitForWindow(page, "(window as any).__roomCode")` calls `page.evaluate("(window as any).__roomCode")`. Browser V8 throws `SyntaxError: Unexpected identifier 'as'`, which `waitForWindow`'s `try { ... } catch {}` silently swallows for 15,000 ms until timeout!
3. **Host `myPlayerId` is `null` & players are never marked ready (`lines 37–38, 60`):** Even with valid JS expressions, `window.__networkClient.myPlayerId` is `null` for the host (`BUG-010`), and line 60 calls `startMatch()` without calling `setReady(true)` on Alpha and Beta (rejected by server `"Need at least 2 ready players"`).
4. **Joining nonexistent room (`lines 90–95`):** Second test navigates `Epsilon` to `&room=OTHER_ROOM`, which was never created; server responds with `"Invalid room code"`, so `window.__roomCode` never initializes.

**Expected Behavior:**
`npx playwright test` should start both servers cross-platform and execute valid JavaScript browser assertions exercising real room creation, ready-up, match start, and room isolation.

**Actual Behavior:**
`npx playwright test` exits with code 1 immediately on Windows, and timed out on both tests on Linux (as preserved in `test-results/.last-run.json`).

**Root Cause:**
Untested E2E test authoring: TypeScript expressions inside string literals, silent `catch {}` masking `SyntaxError`, POSIX-only `bash -c` env assignment, and missing `setReady` / `create_room` steps.

**Reproduction Steps:**
1. Run `npx playwright test --reporter=list`.
2. Inspect `test-results/.last-run.json` and `test-results/**/error-context.md`.

**Evidence:**
- Live execution: `Error: Process from config.webServer was not able to start. Exit code: 1`.
- Committed `test-results/.last-run.json`: `"status": "failed"` on both test IDs.

**Impact:**
Zero automated browser E2E coverage actually functions; real browser multiplayer breakages (`BUG-010`, `BUG-019`) went completely undetected.

**Recommended Fix:**
Use Playwright's `env: { PORT: "31339" }` option with `command: "npx tsx server/index.ts"` in `playwright.config.ts`; pass arrow functions `() => (window as any).__roomCode` (which Playwright transpiles) instead of raw TS strings to `page.evaluate`; fix `BUG-010`; call `setReady(true)` on both clients before `startMatch()`; create the second room instead of joining `"OTHER_ROOM"`.

**Regression Test:**
Run `npx playwright test` in CI on both Linux and Windows and require `2 passed (2)`.

---

### Bug ID: BUG-021

**Title:** Missing `public/assets/weapons/pistol/model.glb` Triggers Browser 404 Console Error That Breaks `scripts/verify-game.mjs` Self-Check (Plus Missing `.glb` MIME & Windows Browser Paths)

**Severity:** High

**Confidence:** Confirmed

**Category:** Infrastructure

**Location:**
- `src/game/boot.ts` (`loadWeapons`), lines 422–453
- `public/assets/weapons/` (contains only `rifle/model.glb` and `sniper/model.glb`; `pistol/model.glb` is missing)
- `scripts/verify-game.mjs`, lines 45, 69–74, 88, 214

**Description:**
`boot.ts:423` unconditionally attempts to load `assets/weapons/pistol/model.glb`, `assets/weapons/rifle/model.glb`, and `assets/weapons/sniper/model.glb`. Because `public/assets/weapons/pistol/model.glb` does not exist in the repository (`CREDITS.md` lists only Rifle `02-G1-0011` and Sniper `02-G1-0012`), every page load triggers a network 404 error logged by Chromium as `console.error("Failed to load resource: the server responded with a status of 404 (Not Found)")`. When `node scripts/verify-game.mjs` runs, its zero-console-errors gate (`line 214`) fails with exit code 1! Additionally, `verify-game.mjs` omits `.glb` from its `MIME` map (`line 45`) and searches only Linux Chromium paths (`/opt/gchrome/...`, `/usr/bin/...`), failing out-of-the-box on Windows unless `CHROMIUM_PATH` is set.

**Expected Behavior:**
Only shipped GLB assets should be requested over HTTP (constructing procedural pistol geometry directly without triggering a 404), and `npm run verify` should pass cross-platform with exit code 0 (once `BUG-002` floor collision is also asserted).

**Actual Behavior:**
`node scripts/verify-game.mjs` fails with `VERIFY FAIL: 1 console error(s): Failed to load resource: the server responded with a status of 404 (Not Found)` (and without `CHROMIUM_PATH` fails with `no usable browser found`).

**Root Cause:**
`"pistol"` included in GLB fetch list at `boot.ts:423` despite no pistol GLB existing in `public/assets/weapons/`.

**Reproduction Steps:**
1. Run `npm run build`.
2. Run `$env:CHROMIUM_PATH="C:\Program Files\Google\Chrome\Application\chrome.exe"; node scripts/verify-game.mjs`.

**Evidence:**
- Live command exited with code `1`: `VERIFY FAIL: 1 console error(s): Failed to load resource: the server responded with a status of 404 (Not Found)`.
- `browser-physics-and-ui.mjs`: `missingPistol404 === true`.

**Impact:**
Every user session logs a 404 error on boot, the pistol falls back to an oversized 1.0m rifle-shaped block (`BUG-034`), and the repository's primary smoke check (`npm run verify`) fails in CI/local runs.

**Recommended Fix:**
Either add a valid `public/assets/weapons/pistol/model.glb` or build the procedural pistol mesh directly without fetching a nonexistent URL; add `".glb": "model/gltf-binary"` and standard Windows Chrome/Edge paths to `scripts/verify-game.mjs`; add a `y > -0.1` floor-integrity assertion to `verify-game.mjs` so floor free-fall (`BUG-002`) is caught automatically!

**Regression Test:**
Execute `npm run build && npm run verify` and assert exit code `0` with `0` HTTP 404 responses.

---

### Bug ID: BUG-022

**Title:** 1.65-Meter Vertical Parallax Mismatch Between Camera Eye Position (`pos.y + 1.62`) and Bullet Raycast Origin (`pos.y - 0.03`) Breaks Crosshair Alignment Over Cover

**Severity:** High

**Confidence:** Confirmed

**Category:** Logic

**Location:**
- `src/game/boot.ts` (`fire` lines 637–638; `updateCamera` lines 952–953; `startGame` line 1062)
- `src/game/world.ts` (`playerSpawn`), line 15

**Description:**
`playerSpawn.y` is `GAME.PLAYER_HEIGHT` (`1.68 m`). `updateCamera()` (`boot.ts:953`) places the Three.js camera at `pos.y + GAME.PLAYER_EYE_HEIGHT + bobY` = `1.68 + 1.62 = 3.30 m` (nearly as tall as the 3.6m outer walls!). Meanwhile, `fire()` (`boot.ts:637–638`) initializes the bullet raycast origin at `pos.y - 0.03` = `1.65 m` — **1.65 meters below the camera lens**!

**Expected Behavior:**
Hitscan FPS bullets must originate from the exact camera position (`this.camera.position`) along the camera forward ray so the screen-center crosshair matches bullet impact at all distances (while visual tracers originate from the muzzle and converge to `_end`).

**Actual Behavior:**
Camera renders from ~3.30 m elevation while bullets fire from ~1.65 m elevation (`waist/chest` height relative to camera). Aiming clearly over any crate (`1.1 m–2.0 m` in `MAP_BLOCKS`) or barrier (`1.15 m–1.25 m`) shows an unobstructed target in the crosshair while every shot hits the crate directly in front of the player.

**Root Cause:**
Confused coordinate convention for `pos.y`: `world.ts:15` and `boot.ts:1062` treat `pos.y` as `1.68`, `fire()` treats `pos.y` as eye height (`pos.y - 0.03`), and `updateCamera()` treats `pos.y` as foot height (`pos.y + 1.62`).

**Reproduction Steps:**
1. Stand behind barrier `{ x: 0, z: -9, h: 1.25 }` once floor collision is active (or inspect `boot.ts:637–638` vs `953`).
2. Aim over the barrier at an enemy: camera at `y ≈ 2.46–3.30` clears the `1.25m` barrier, whereas ray at `y ≈ 0.81–1.65` intersects the barrier or misses below crosshair.

**Evidence:**
- `src/game/boot.ts:637–638`: `_origin.copy(getPlayerPosition() || this.playerPos); _origin.y -= 0.03;`
- `src/game/boot.ts:953`: `this.camera.position.set(pos.x, pos.y + GAME.PLAYER_EYE_HEIGHT + bobY, pos.z);`

**Impact:**
Violates core FPS ballistics (`info.md:135`: *"crosshair aligned with the impact point"*): cover peeking and headshots behave unpredictably.

**Recommended Fix:**
Define `pos.y` cleanly as capsule center (`0.84 m` when standing on `y = 0`), place camera at `(pos.x, pos.y - GAME.PLAYER_HEIGHT / 2 + GAME.PLAYER_EYE_HEIGHT + bobY, pos.z)` (`1.62 m`), and raycast from `this.camera.position` (computing a separate `_muzzleOrigin` only for `this.effects.tracer(_muzzleOrigin, _end)`).

**Regression Test:**
Place a `1.25 m` barrier between player (`z = -7`) and bot head (`y = 1.82, z = -11`), align camera pitch with the bot's head, call `fire()`, and assert the bot's head is hit rather than the barrier.

---

## Medium Findings (`BUG-023` – `BUG-032`)

### Bug ID: BUG-023

**Title:** Pausing the Game (`Escape` / Tab Blur) Does Not Pause Physics or `RoundManager` Timers, Auto-Unpauses on `buy → freeze`, and Accumulates Velocity on Title Screen

**Severity:** Medium

**Confidence:** Confirmed

**Category:** Logic

**Location:**
- `src/game/boot.ts` (`update`, `resetPlayerState`), lines 530–533, 833–856
- `src/pages/Home.tsx` (`#pause-screen`), line 77

**Description:**
In `Game.update(dt)` (`boot.ts:835–853`), `stepPhysics(dt)` (line 838) and `this.roundManager.update(dt)` (line 844) run **before** `if (this.mode === "title")` (line 846) and `if (this.mode !== "playing") return;` (line 853):
1. While `mode === "paused"`, `#pause-screen` explicitly promises *"خذ نفسًا. الجولة لن تتقدم حتى تعود."* ("Take a breath. The round will not advance until you return."), yet `roundManager.update(dt)` continues counting down! If paused during Round 1's hidden `"buy"` state, after 20s `onRoundStateChanged("freeze")` calls `this.setMode("playing")` — **forcibly unpausing the game while the user is away**! If paused during `"active"`, the round timer expires and loses the round while paused.
2. While on the Title Screen (`mode === "title"`), `stepPhysics(dt)` continuously accelerates `playerBody` downward, and `resetPlayerState()` (`setPlayerPosition`) never resets `playerBody`'s linear velocity (`setPlayerVelocity(0, 0, 0)` is never called).

**Expected Behavior:**
In solo mode (`!this.networkMode`), `stepPhysics(dt)` and `roundManager.update(dt)` must not advance when `this.mode === "title"`, `"paused"`, `"victory"`, or `"gameover"`, and `resetPlayerState()` must zero linear velocity (`setPlayerVelocity(0, 0, 0)`).

**Actual Behavior:**
Physics and round timers advance continuously on the title screen and while paused, violating the pause modal's stated behavior.

**Root Cause:**
Unconditional placement of `stepPhysics(dt)` and `roundManager.update(dt)` at the top of `Game.update(dt)`.

**Reproduction Steps:**
1. Start solo match, press `Escape` to open `#pause-screen`, wait 21 seconds: `#pause-screen` closes itself automatically (`onRoundStateChanged("freeze")` → `setMode("playing")`)!

**Evidence:**
- `src/game/boot.ts:838, 844, 846, 853`: `stepPhysics(dt)` and `this.roundManager.update(dt)` precede `if (this.mode !== "playing") return`.

**Impact:**
Players lose rounds or get unpaused unexpectedly while tabbed out or paused.

**Recommended Fix:**
Gate `stepPhysics(dt)` and `this.roundManager.update(dt)` on `(this.networkMode || this.mode === "playing" || this.mode === "buy")` (and exclude `"paused"` in solo mode); call `setPlayerVelocity(0, 0, 0)` in `resetPlayerState()`.

**Regression Test:**
Enter `"active"` state, record `roundTimeLeft`, pause for 2 seconds, and assert `roundTimeLeft` and `getPlayerPosition()` are unchanged.

---

### Bug ID: BUG-024

**Title:** Instant Reload-Cancel Exploit (`weaponSystem.reload()` Refills Magazine at `t = 0`), No Keybind to Re-Equip Pistol, and Semi-Auto Weapons Fire Full-Auto Over Network

**Severity:** Medium

**Confidence:** Confirmed

**Category:** Logic

**Location:**
- `src/game/boot.ts` (`switchWeapon`, `reload`, `handleActions`, `update`), lines 607–626, 828–830, 871–882, 913–916, 928
- `src/game/systems/weapons.ts` (`reload`), lines 95–103

**Description:**
1. **Instant reload-cancel (`boot.ts:620` + `871–882`):** `Game.reload()` calls `this.weaponSystem.reload()` at `t = 0`, which **immediately** transfers bullets from `reserve` into `magazine` before `reloadTimer` (`1.4s–2.35s`) even begins! When `reloadTimer` later hits `0` (`lines 874–880`), `needed` is `0` (duplicate dead code). Pressing `R` followed immediately by `1`/`2` (`switchWeapon`, which sets `this.reloadTimer = 0`) cancels the reload wait while keeping the full magazine!
2. **Cannot re-equip Pistol (`boot.ts:829–830`):** `Digit1` equips `"rifle"` and `Digit2` equips `"sniper"`. Once a player buys/equips a rifle or sniper, there is **no keybind (`Digit3`, scroll wheel, etc.) to switch back to `"pistol"`** even when primary ammo hits `0/0`!
3. **Semi-auto full-auto network bug (`boot.ts:913–916, 928`):** Locally, `this.triggerPressed` is cleared on line 916 before `sendPlayerInput` on line 928 (`fire: this.triggerHeld || this.triggerPressed`). Thus a fast sub-frame tap drops `fire: false` over the network, whereas holding LMB with a semi-auto weapon (`pistol`, `sniper`) sends `fire: true` every frame, firing full-auto on the server!

**Expected Behavior:**
1. `reload()` should check `this.weaponSystem.canReload()` at `t = 0` and only call `this.weaponSystem.reload()` when `reloadTimer` reaches `0`.
2. Provide keybinds for all owned slots (`1` Primary / Rifle, `2` Sniper / Secondary, `3` Pistol, `4` Knife).
3. Compute `const wantsFire = ...` once per frame respecting `WEAPONS[currentWeapon].automatic` and pass that exact boolean to both local `fire()` and `sendPlayerInput()`.

**Actual Behavior:**
Weapon switching instantly completes reloads, sidearm pistol becomes permanently inaccessible after equipping primary, and network firing mismatches semi-auto rules.

**Root Cause:**
Premature state mutation in `reload()`, missing slot keybinds in `handleActions()`, and mutating `this.triggerPressed = false` before constructing `C2SPlayerInput`.

**Reproduction Steps:**
1. Buy Rifle + Sniper, fire 10 Rifle shots (`20/90`), press `R`, immediately press `2` then `1`: Rifle is `30/80` in `< 0.05s` instead of `1.65s`, and pressing `1`/`2`/`3` can never select Pistol.

**Evidence:**
- `src/game/boot.ts:620`: `if (this.weaponSystem.reload()) { this.reloadTimer = ... }`
- `src/game/boot.ts:829–830`: only `Digit1` (`rifle`) and `Digit2` (`sniper`) exist.
- `src/game/boot.ts:916 vs 928`: `this.triggerPressed = false` precedes `sendPlayerInput`.

**Impact:**
Substantial weapon-handling defects in both solo and multiplayer combat.

**Recommended Fix:**
Use `if (this.reloadTimer <= 0 && this.weaponSystem.canReload())` in `Game.reload()`, call `this.weaponSystem.reload()` solely when `reloadTimer` finishes, bind `Digit3` to `"pistol"`, and hoist `const fireThisFrame = ...` before clearing `this.triggerPressed`.

**Regression Test:**
Unit/integration test verifying magazine count stays unchanged until `reloadTimer` elapses, weapon switch mid-reload aborts refill, `Digit3` equips pistol, and holding LMB with pistol emits only 1 shot on server.

---

### Bug ID: BUG-025

**Title:** Unimplemented Protocol Messages (`chat`, `player_joined`, `player_spawned`, `match_over`), Missing Server Credit Rewards, and Duplicate Purchases Deducting Credits Without Benefit

**Severity:** Medium

**Confidence:** Confirmed

**Category:** API

**Location:**
- `src/shared/types.ts`, lines 82–85, 120–123, 168–176, 224–228
- `server/index.ts`, lines 208–221, 394–406, 601–620, 686–724

**Description:**
1. **Protocol contract gaps:** `src/shared/types.ts` defines `C2SChat`, `S2CPlayerJoined`, `S2CPlayerSpawned`, and `S2CMatchOver`, and `boot.ts` wires handlers for `onPlayerJoined` and `onPlayerSpawned` (while omitting `onPlayerList`!). However, `server/index.ts` rejects `type: "chat"` with `"Unknown message type"` and **never emits** `player_joined`, `player_spawned`, or `match_over`.
2. **Zero credit income in multiplayer (`server/index.ts:601–620`):** Killing an enemy increments `shooter.kills` and broadcasts `score_update` with unchanged `shooter.credits` (`800`); neither kill rewards (`$150`) nor round rewards (`$1400`/`$900`) exist on the server, making `$1000` SMG, `$1500` Rifle, and `$2400` Sniper impossible to purchase legitimately. Also `score_update` is not emitted for the victim's `deaths++` until 3s later on respawn.
3. **Duplicate purchase waste (`server/index.ts:686–724`):** `handlePurchase("armor")` sets `p.armor = 50` without checking if `p.armor >= 50` (charging `$650` for `+0` armor on repeat clicks), and weapon purchase does not check if `p.weapon === data.item`.

**Expected Behavior:**
Every shared message in `src/shared/types.ts` should be consistently emitted and handled by both sides (or removed); server kills/rounds should award credits per `GAME` config; duplicate purchases of already-owned weapons or full armor should be rejected without deducting credits.

**Actual Behavior:**
`chat` errors out, `boot.ts`'s `onPlayerJoined`/`onPlayerSpawned` are dead handlers, legitimate multiplayer credits never exceed `$800`, and double-clicking buy deducts money twice.

**Root Cause:**
Drift between `src/shared/types.ts`, `server/index.ts`, and `src/game/boot.ts`.

**Reproduction Steps:**
1. Emit `{ type: "chat", message: "hi" }` to server → receives `{ type: "error", message: "Unknown message type" }`.
2. Score a kill on server → `score_update.credits` remains `800`.

**Evidence:**
- `server/index.ts:210–220` (no `case "chat"`), `604–619` (`shooter.credits` never incremented), `686–693` (`p.armor = 50`).

**Impact:**
Broken multiplayer economy progression and silent protocol dead ends.

**Recommended Fix:**
Award `GAME.KILL_REWARD` on kills and round rewards on round end; guard duplicate purchases in `handlePurchase`; emit `player_joined` on `handleJoinRoom` (or handle `onPlayerList` in `boot.ts`); implement or remove `C2SChat`.

**Regression Test:**
Integration test asserting kill increases `shooter.credits` by `150`, victim receives immediate `score_update` with `deaths: 1`, and duplicate purchase returns `"Already owned"` error with credits intact.

---

### Bug ID: BUG-026

**Title:** Socket Disconnect Leaves Ghost Players in `room.players` Permanently Occupying `maxPlayers` Slots, Skewing Team Balance, and Leaving `in_progress` Host Unreassigned

**Severity:** Medium

**Confidence:** Confirmed

**Category:** Logic

**Location:**
- `server/index.ts` (`disconnect`, `getTeamCounts`, `handleJoinRoom`), lines 120–127, 224–261, 360

**Description:**
When a client disconnects without sending `leave_room` (closing tab, network drop), `socket.on("disconnect")` sets `p.disconnectedAt = Date.now(); p.alive = false;` and deletes `socketToPlayerId`/`socketToRoom`, **but leaves `p` inside `room.players` forever**! Because there is no reconnection token mechanism (reconnecting gets a brand-new `socket.id`) and no garbage collection of `disconnectedAt !== null` entries:
1. `room.players.size >= room.maxPlayers` (`line 360`) counts ghost players, permanently shrinking room capacity until the room becomes `"Room is full"` with 0–1 live humans!
2. `getTeamCounts(room)` (`lines 120–127`) counts ghost players, skewing team auto-assignment and blocking `set_team` as `"Team would be unbalanced"`.
3. `updateRoomPlayers(room)` broadcasts ghost players in `player_list` as active lobby members.
4. Host migration (`line 240`) only runs `if (room.status === "waiting")`, leaving `hostId` pointing to a dead socket if the host disconnects mid-match.
5. In the 10s empty-room timer (`lines 250–256`), `rooms.delete(roomCode)` runs without calling `broadcastRoomList()`, leaving deleted rooms in clients' `room_list`.

**Expected Behavior:**
Disconnected players without an active session-reclaim token should be removed from `room.players` (immediately in `"waiting"` rooms, or after a bounded grace period in `"in_progress"` rooms), excluded from `getTeamCounts` and `maxPlayers` checks, host migrated in all states, and `broadcastRoomList()` invoked whenever a room is auto-closed.

**Actual Behavior:**
Disconnected entries leak inside `room.players` for the lifetime of the room.

**Root Cause:**
Half-implemented soft-disconnect (`disconnectedAt`) with no session-reclaim protocol and no TTL sweep.

**Reproduction Steps:**
1. Create a room with `maxPlayers: 2`.
2. Connect Client B, join room, and abruptly `disconnect()` Client B.
3. Connect Client C and attempt `join_room`: rejected with `"Room is full"` despite only 1 connected player!

**Evidence:**
- `server/index.ts:233–235`: sets `p.disconnectedAt = Date.now()` without `room.players.delete(playerId)`.
- `server/index.ts:360`: `if (room.players.size >= room.maxPlayers)`.

**Impact:**
Normal browser refreshes or tab closures progressively brick multiplayer lobbies.

**Recommended Fix:**
Delete disconnected players from `room.players` in `"waiting"` state immediately (calling `updateRoomPlayers` and `broadcastRoomList`), filter `!p.disconnectedAt` in `getTeamCounts` and capacity checks, migrate `hostId` regardless of `room.status`, and call `broadcastRoomList()` inside the 10s cleanup timer.

**Regression Test:**
Test 5 sequential join-then-disconnect cycles in a `maxPlayers: 2` room and assert the 6th client joins cleanly and teams remain 1v1 balanced.

---

### Bug ID: BUG-027

**Title:** Broken `tsconfig.server.json` (`../src/shared/types.ts` Escapes Repo Root, `TS5096` Blocks Emit, Omitted From `tsc -b`) and `@dimforge/rapier3d-compat` Crashes Vitest ESM Loader

**Severity:** Medium

**Confidence:** Confirmed

**Category:** Infrastructure

**Location:**
- `tsconfig.json`, lines 1–10
- `tsconfig.server.json`, lines 1–8
- `tsconfig.node.json`, lines 12–16, 23
- `vitest.config.ts`, lines 1–9

**Description:**
1. `tsconfig.server.json` sits at the repository root yet specifies `"include": ["server/index.ts", "../src/shared/types.ts"]` (`../src` resolves outside the repo to the parent Desktop folder!).
2. `tsconfig.server.json` sets `"outDir": "./dist/server"` while inheriting `"noEmit": true` and `"allowImportingTsExtensions": true` from `tsconfig.node.json`. Running `tsc -p tsconfig.server.json` emits **zero files**, and passing `--noEmit false` fails with **`error TS5096: Option 'allowImportingTsExtensions' can only be used when either 'noEmit' or 'emitDeclarationOnly' is set`**. Thus there is **no working production build for `server/index.ts`**.
3. `tsconfig.json` omits `tsconfig.server.json` from `references`, and `tsconfig.node.json` only includes `vite.config.ts` (excluding `scripts/build-output.ts`, `playwright.config.ts`, `vitest.config.ts`).
4. Importing `src/game/systems/collision.ts` (or `boot.ts`) in any Vitest test crashes immediately with `ReferenceError: exports is not defined in ES module scope` because `@dimforge/rapier3d-compat@0.17.3` declares `"type": "module"` while shipping CommonJS `exports.` syntax in `rapier_wasm3d.js`.

**Expected Behavior:**
`tsc -b` should type-check all client, server, script, and test TypeScript files; server production compilation (or bundling via `esbuild`/`tsup`) should emit runnable JS in `dist/server`; Vitest should be able to import physics/collision modules cleanly.

**Actual Behavior:**
Server cannot be compiled to `dist/server` (`TS5096`), `../src/shared/types.ts` points outside the repository, and Vitest crashes whenever any test imports `collision.ts`.

**Root Cause:**
Misconfigured `tsconfig.server.json` inheritance/paths and upstream packaging quirk in `@dimforge/rapier3d-compat`.

**Reproduction Steps:**
1. Run `npx tsc -p tsconfig.server.json --showConfig` (shows `"../src/shared/types.ts"` missing from `files`).
2. Run `npx tsc -p tsconfig.server.json --noEmit false` → `error TS5096`.
3. Import `@dimforge/rapier3d-compat` in Vitest → `ReferenceError: exports is not defined in ES module scope`.

**Evidence:**
- Recorded verbatim in `docs/audit/EXECUTION_RESULTS.md`.

**Impact:**
Prevents compiling a production server artifact and blocks unit-testing `collision.ts` and `boot.ts` in Vitest (which directly contributed to `BUG-002` and `BUG-011` escaping detection!).

**Recommended Fix:**
Fix `tsconfig.server.json` (`"include": ["server/**/*.ts", "src/shared/**/*.ts", "src/game/config.ts", "src/game/systems/damage.ts"]`, override `"allowImportingTsExtensions": false, "noEmit": false` or bundle server with `esbuild`), add `tsconfig.server.json` to `tsconfig.json` references, and configure a browser/WASM compatible setup or mock/transform for Rapier in `vitest.config.ts`.

**Regression Test:**
Run `npm run check` and server build command in CI and verify `dist/server/server/index.js` is emitted and starts cleanly with `node`.

---

### Bug ID: BUG-028

**Title:** Unthrottled 60 Hz `player_input` Transmission With Immediate Full-Room Broadcast Fan-Out ($O(N^2 \times 60\text{ Hz})$) While `inputSendTimer` Is Unused

**Severity:** Medium

**Confidence:** Confirmed

**Category:** Performance

**Location:**
- `src/game/boot.ts` (`inputSendTimer` line 93; `update` lines 922–934)
- `server/index.ts` (`handlePlayerInput` lines 533–537; `TICK_RATE` line 25)

**Description:**
`boot.ts:93` declares `private inputSendTimer = 0;` (clearly intended to throttle network sends to ~20–30 Hz), but **never reads or updates it**. Instead, `Game.update(dt)` sends `player_input` on every 60 Hz simulation step (even when stationary with zero state change!), and `server/index.ts:533–537` immediately broadcasts `player_updated` to **every player in the room** (including echoing back to the sender, who ignores it at `boot.ts:238`!) on every received input rather than aggregating world snapshots on the 30 Hz server tick!

**Expected Behavior:**
Client throttles input packets (e.g. 20–30 Hz via `inputSendTimer`, immediately flushing discrete actions like `fire`/`reload`), and server aggregates player transforms into a single 20–30 Hz room state snapshot per tick (`N` messages/tick instead of `N²` per client frame).

**Actual Behavior:**
In a full 10-player room (`maxPlayers: 10`), clients send `600` packets/sec and the server emits **`6,000` individual Socket.IO messages/sec per room** (`600,000` messages/sec at `MAX_ROOMS = 100`!).

**Root Cause:**
`inputSendTimer` left unimplemented (`TS6133`) and event-driven broadcast inside `handlePlayerInput` instead of tick-driven snapshot broadcast.

**Reproduction Steps:**
1. Inspect `src/game/boot.ts:93` (`unused`) and `922–934` vs `server/index.ts:533–537`.

**Evidence:**
- `tsc --noUnusedLocals`: `src/game/boot.ts(93,11): error TS6133: 'inputSendTimer' is declared but its value is never read.`

**Impact:**
Quadratic bandwidth and event-loop serialization bottleneck under multi-player room load.

**Recommended Fix:**
Throttle continuous movement/look updates using `this.inputSendTimer` (e.g. `1 / 30`s) while immediately flushing discrete triggers, use `socket.to(roomCode)` instead of `io.to(roomCode)` where sender doesn't need echo (or send `ack` SeqId for client reconciliation), and emit batched room snapshots inside the 30 Hz server tick loop.

**Regression Test:**
Benchmark a 10-client room over 1 second and assert server outbound message count is `<= 350/sec` (`10 × 30 Hz` snapshots) rather than `6,000/sec`.

---

### Bug ID: BUG-029

**Title:** 3.37 MB Monolithic Client JS Bundle + Duplicate Unused 1.70 MB `public/rapier_wasm3d_bg.wasm` + Unused Heavy Dependencies (`phaser`, `lucide-react`)

**Severity:** Medium

**Confidence:** Confirmed

**Category:** Performance

**Location:**
- `dist/assets/index-*.js` (`3,365.22 kB` minified / `1,159.58 kB` gzip)
- `public/rapier_wasm3d_bg.wasm` (`1,698,091` bytes)
- `src/game/systems/collision.ts`, line 15
- `package.json`, lines 16–17 (`lucide-react`, `phaser`)

**Description:**
1. `@dimforge/rapier3d-compat` embeds the entire 1.70 MB Rapier WASM binary **base64-encoded inside the JavaScript bundle** (~2.27 MB of base64 JS text!), inflating the single main entry bundle `dist/assets/index-*.js` to **3.37 MB** (blocking initial parse/compile before the title screen can render).
2. Simultaneously, `public/rapier_wasm3d_bg.wasm` (`1.70 MB`) is copied into `dist/rapier_wasm3d_bg.wasm`, and `collision.ts:15` passes `{ module_or_path: "/rapier_wasm3d_bg.wasm" }` — which `@dimforge/rapier3d-compat` ignores in favor of its embedded base64 payload (proven in `browser-physics-and-ui.mjs`: zero HTTP requests were made for `/rapier_wasm3d_bg.wasm`!). Thus `dist/` ships **two copies** of Rapier WASM totaling ~4.0 MB!
3. `phaser` (`^3.90.0`) and `lucide-react` (`^0.562.0`) are listed in `dependencies` with zero imports anywhere in the codebase.

**Expected Behavior:**
Code-split Three.js, Rapier, and Socket.IO via `manualChunks` / dynamic `import()`, ship WASM once (using `@dimforge/rapier3d` or `rapier_wasm3d_bg.wasm` without base64 duplication), compress 4.8 MB weapon GLBs (Draco/Meshopt), and remove unused dependencies.

**Actual Behavior:**
3.37 MB main-thread blocking JS parse + 1.70 MB dead WASM file in `dist/` + 4.80 MB uncompressed GLBs = **9.87 MB** build output for a single-map arena.

**Root Cause:**
Using `-compat` base64 package alongside a manual `.wasm` copy in `public/`, with no Vite chunk splitting.

**Reproduction Steps:**
1. Run `npm run build` → `dist/assets/index-D9kif4SB.js 3,365.22 kB`.
2. Run `node docs/audit/repro/browser-physics-and-ui.mjs` → confirms `/rapier_wasm3d_bg.wasm` is never requested.

**Evidence:**
- `npm run build` output and `browser-physics-and-ui.mjs` (`subpathWasm404: false` because `@dimforge/rapier3d-compat` never fetches `/rapier_wasm3d_bg.wasm`).

**Impact:**
Slow cold-start load and main-thread JS parse jank on mid-range/mobile networks, plus bloated install/build size.

**Recommended Fix:**
Switch to non-base64 WASM loading (or remove `public/rapier_wasm3d_bg.wasm`), split `three` and `rapier` into async/manual chunks loaded on demand, and prune unused `phaser` and `lucide-react`.

**Regression Test:**
Assert initial entry JS chunk size `< 500 kB` after minification in build verification.

---

### Bug ID: BUG-030

**Title:** Vacuous Disconnect Test in `src/game/net/multiplayer.test.ts` Waits 6,000ms *Before* Calling `a.disconnect()` and Skips Its Assertion

**Severity:** Medium

**Confidence:** Confirmed

**Category:** Infrastructure

**Location:**
- `src/game/net/multiplayer.test.ts`, lines 190–198

**Description:**
The final integration test in `multiplayer.test.ts` is ordered backwards:
```ts
it("disconnecting a client removes or marks that player correctly", async () => {
  const left = await new Promise<any>((resolve) => {
    const t = setTimeout(() => resolve(null), 6000);
    const h = (msg: any) => { if (msg && msg.type === "player_left") { clearTimeout(t); resolve(msg); } };
    b.socket.on("message", h);
  });
  a.disconnect();
  if (left) expect(left.type).toBe("player_left");
});
```
Because `await new Promise(...)` executes **before** `a.disconnect()`, the promise always stalls for the full `6,000 ms` timeout and resolves to `null`. Then `a.disconnect()` runs, and `if (left)` skips the `expect(...)` completely!

**Expected Behavior:**
Create the listener promise *without* `await`, invoke `a.disconnect()`, then `await` the promise and unconditionally assert `expect(left).not.toBeNull(); expect(left.playerId).toBe(a.socket.id);`.

**Actual Behavior:**
Test wastes 6.0 seconds per run (`6005ms` in Vitest output) and passes with **0 assertions executed** even if server disconnect handling is completely deleted.

**Root Cause:**
Premature `await` before triggering action + conditional `if (left) expect(...)` anti-pattern.

**Reproduction Steps:**
1. Run `npm test` and observe `✓ disconnecting a client removes or marks that player correctly 6005ms`.

**Evidence:**
- `src/game/net/multiplayer.test.ts:191–197` + live Vitest duration `6005ms`.

**Impact:**
False sense of test coverage on player disconnect behavior (contributing to `BUG-026` going unnoticed) and unnecessary 6s test slowdown.

**Recommended Fix:**
Start `const leftPromise = b.waitFor("player_left");`, call `a.disconnect();`, then `const left = await leftPromise; expect(left.playerId).toBe(a.socket.id);`.

**Regression Test:**
Verify the test completes in `< 200ms` and fails if `broadcastToRoom(..., { type: "player_left" })` is commented out.

---

### Bug ID: BUG-031

**Title:** `Game.dispose()` Leaks Active Socket.IO Connection, Stale Singleton Callbacks, and Per-Join Remote Player GPU Geometries/Materials

**Severity:** Medium

**Confidence:** High confidence

**Category:** Performance

**Location:**
- `src/game/boot.ts` (`Game` constructor lines 201–358; `onPlayerLeft` lines 230–236; `spawnRemotePlayer` lines 777–788; `dispose` lines 1030–1053)
- `src/game/net/client.ts` (`networkClient`), line 221

**Description:**
1. `Game.dispose()` stops the loop, input, audio, bots, physics, and WebGLRenderer, **but never calls `networkClient.disconnect()` and never clears the 12 `networkClient.on*` closures** pointing to the disposed `Game` instance! When `Home` unmounts, the background WebSocket stays open and incoming server events continue mutating the dead `Game` instance (including accessing DOM nodes or `scene`).
2. `spawnRemotePlayer()` (`boot.ts:777–788`) allocates fresh `MeshStandardMaterial`, `CapsuleGeometry`, and `SphereGeometry` per joining player, and `onPlayerLeft` (`boot.ts:230–236`) calls `this.scene.remove(rp.mesh)` **without disposing `geometry` or `material`**, leaking GPU buffers whenever players join/leave a room before `Game.dispose()`.
3. `Game.dispose()` also leaves `window.__roomCode`, `window.__GAME_READY__`, and `window.__ASSETS_READY__` set on `window`.

**Expected Behavior:**
`Game.dispose()` must disconnect `networkClient` (when `this.networkMode` is true) and null out registered callbacks; `onPlayerLeft` (and `BotManager.dispose()`) must dispose geometries and materials removed from the scene.

**Actual Behavior:**
Active WebSocket connections, closures, and GPU geometries/materials leak across mount/unmount and join/leave cycles.

**Root Cause:**
Missing `networkClient` cleanup in `boot.ts:dispose()` and missing `.dispose()` calls in `onPlayerLeft` and `BotManager.dispose()`.

**Reproduction Steps:**
1. Mount `Home` in `?mp=1` mode, unmount `Home` (`stopGame()`), and check `window.__networkClient.isConnected` → still `true`!

**Evidence:**
- `src/game/boot.ts:1030–1053` (`dispose()` contains zero references to `networkClient`).
- `src/game/boot.ts:231–235` & `src/game/ai/bot.ts:431–435` (`scene.remove(...)` without geometry/material disposal).

**Impact:**
Socket/memory/VRAM leaks during multiplayer churn and React remounts.

**Recommended Fix:**
Call `if (this.networkMode) networkClient.disconnect()` and clear all `networkClient.on*` handlers inside `Game.dispose()`; share static geometry/materials across bots and remote players or dispose them on removal.

**Regression Test:**
Start game in MP mode, call `stopGame()`, and assert `networkClient.isConnected === false` and `renderer.info.memory.geometries === 0`.

---

### Bug ID: BUG-032

**Title:** Per-Frame Heap Allocations in Bot AI (`new THREE.Vector3` Every Tick) and Redundant `updateCamera()` Execution Twice Per Frame

**Severity:** Medium

**Confidence:** High confidence

**Category:** Performance

**Location:**
- `src/game/ai/bot.ts` (`perceive` lines 215–220; `updateEngaging` lines 299–306; `lookAt` line 353)
- `src/game/boot.ts` (`onBotFire` line 737; `update` line 946; `render` line 979)

**Description:**
Despite `info.md:50` specifying zero allocations in the 60 Hz hot loop:
1. `BotController.perceive()` executes for every alive bot on **every 60 Hz tick** and allocates **3 `new THREE.Vector3` instances per bot per frame** (`new THREE.Vector3(0, 1.5, 0)` × 2 + `new THREE.Vector3(0, 0, 1)`), plus `this.position.clone()` in `lookAt()` every frame while aiming/engaging (`~1,680` short-lived `Vector3` allocations/sec with 7 bots).
2. `Game.update(dt)` calls `this.updateCamera(dt)` at line 946, and `Game.render()` calls `this.updateCamera(dt)` **a second time** at line 979 on every frame — computing `camera.updateProjectionMatrix()`, double-applying `THREE.MathUtils.lerp` (making camera FOV and weapon sway frame-rate dependent!), and touching DOM `classList.toggle` twice per frame.

**Expected Behavior:**
Reuse module-scoped scratch vectors (`_v1`, `_v2`, `_v3`, `_upOffset`, `_forward`) in `BotController` and call `updateCamera` once per rendered frame with frame-rate-independent exponential smoothing (`1 - Math.exp(-k * dt)`).

**Actual Behavior:**
Thousands of avoidable GC allocations per second during active rounds and frame-rate-dependent double camera lerping.

**Root Cause:**
Ad-hoc `new THREE.Vector3(...)` and `.clone()` calls inside 60 Hz methods even though scratch vectors `_v1.._v3` were declared at the top of `bot.ts:50–52`.

**Reproduction Steps:**
1. Inspect `src/game/ai/bot.ts:215–220, 353` and `src/game/boot.ts:946, 979`.

**Evidence:**
- `src/game/ai/bot.ts:215–220`:
  ```ts
  _v1.copy(this.position).add(new THREE.Vector3(0, 1.5, 0));
  _v2.copy(playerPos).add(new THREE.Vector3(0, 1.5, 0));
  ...
  const facing = new THREE.Vector3(0, 0, 1).applyQuaternion(this.group.quaternion);
  ```

**Impact:**
Minor-GC frame spikes on low-end / mobile browsers and faster camera snap at 120/144 Hz vs 60 Hz monitors.

**Recommended Fix:**
Replace inline `new THREE.Vector3` / `.clone()` in `perceive`, `lookAt`, `updateEngaging`, and `onBotFire` with module-level scratch vectors; remove duplicate `updateCamera` from `update()` and use `1 - Math.exp(-12 * dt)` in `render()`.

**Regression Test:**
Monkey-patch `THREE.Vector3` constructor counter during 60 ticks of `BotManager.update()` and assert `0` heap allocations.

---

## Low Findings (`BUG-033` – `BUG-037`)

### Bug ID: BUG-033

**Title:** Mute Button (`#mute-btn`) Physically Overlaps Ammo HUD Panel (`.ammo-panel`) During Gameplay

**Severity:** Low

**Confidence:** Confirmed

**Category:** UI

**Location:**
- `src/index.css`, line 2 (`body[data-mode="playing"] .mute-btn` vs `.ammo-panel`)
- `src/pages/Home.tsx`, lines 37, 84

**Description:**
In `src/index.css`, `.ammo-panel` is positioned at `bottom: 28px; left: 30px` with total rendered height ~92 px (top edge ~`120 px` from bottom). Meanwhile, `body[data-mode="playing"] .mute-btn` sets `bottom: 105px; left: 28px`, causing `#mute-btn` (`الصوت: يعمل`) to overlap the top border and weapon name (`SP-9`) of `.ammo-panel`! Furthermore, when `mode === "paused"`, `#mute-btn` jumps back to `top: 22px; left: 22px` because the selector only matches `data-mode="playing"`.

**Expected Behavior:**
`#mute-btn` should clear `.ammo-panel` with comfortable margin (e.g. `bottom: 132px; left: 30px` or remain in top-left `top: 22px; left: 28px`).

**Actual Behavior:**
Visible collision between `#mute-btn` and `.ammo-panel` weapon label in gameplay.

**Root Cause:**
Hardcoded `bottom: 105px` smaller than `.ammo-panel` bottom offset + height (`28 + 92 = 120px`).

**Reproduction Steps:**
1. Open `verification-shots/02-gameplay.png` and inspect the bottom-left corner.

**Evidence:**
- Visually confirmed in `verification-shots/02-gameplay.png`.

**Impact:**
Visual polish defect obscuring the equipped weapon's name in the HUD.

**Recommended Fix:**
Adjust `body[data-mode="playing"] .mute-btn, body[data-mode="paused"] .mute-btn` to `bottom: 134px; left: 30px` (or keep it consistently at `top: 22px; left: 28px`).

**Regression Test:**
Playwright bounding-box check asserting `muteBox.bottom <= ammoBox.top - 6` in `"playing"` mode.

---

### Bug ID: BUG-034

**Title:** Fallback Pistol Viewmodel Uses 1.0-Meter Sniper Dimensions and Killfeed Displays Hardcoded Korean Text (`특수 요원`) in an Arabic RTL UI

**Severity:** Low

**Confidence:** Confirmed

**Category:** UI

**Location:**
- `src/game/boot.ts` (`makeFallbackWeapon` lines 455–463; `onBotKilled` line 752)

**Description:**
1. `makeFallbackWeapon(id)` checks `id === "rifle" ? 0.75 : 1.0` (`line 458`) with a `0.45 m` barrel at `z = -0.55`. Because `pistol/model.glb` is missing (`BUG-021`), `"pistol"` hits the `else` branch intended for `"sniper"`, rendering a massive **1.0-meter olive-green beam** filling the lower-right viewport (`verification-shots/02-gameplay.png`)!
2. `onBotKilled` (`boot.ts:752`) writes `item.innerHTML = '<b>أنت</b> › 특수 요원 <span>+$150</span>'` — mixing Korean `"특수 요원"` ("Special Agent") into an entirely Arabic RTL UI (whereas legacy `onEnemyKilled` at line 794 properly used Arabic `"مقاتل"` / `"مهاجم"` / `"ثقيل"`).

**Expected Behavior:**
Procedural fallback pistol should have compact handgun proportions (~`0.22 m` length), and bot killfeed entries should use localized Arabic role labels via `textContent`/DOM elements rather than mixed-language `innerHTML`.

**Actual Behavior:**
Starting pistol looks like a 1m cannon barrel and every bot kill prints Korean `"특수 요원"` in the killfeed.

**Root Cause:**
Binary ternary `id === "rifle" ? ... : ...` ignoring `"pistol"` and leftover LLM/template string `"특수 요원"` in `boot.ts:752`.

**Reproduction Steps:**
1. Inspect `verification-shots/02-gameplay.png` (1m olive block for SP-9 pistol) and `src/game/boot.ts:752`.

**Evidence:**
- `src/game/boot.ts:458`: `new THREE.BoxGeometry(0.11, 0.13, id === "rifle" ? 0.75 : 1.0)`
- `src/game/boot.ts:752`: ``item.innerHTML = `<b>أنت</b> › 특수 요원 <span>+$${GAME.KILL_REWARD}</span>`;``

**Impact:**
Jarring visual and localization defects on every single-player round.

**Recommended Fix:**
Add dedicated compact geometry for `id === "pistol"` (`0.06 × 0.11 × 0.24`) and replace `"특수 요원"` with Arabic bot role names constructed safely via DOM nodes instead of `innerHTML`.

**Regression Test:**
Assert `window.__gameDebug().weapon.size[2] < 0.4` when pistol is equipped and killfeed text matches Arabic script.

---

### Bug ID: BUG-035

**Title:** Dead Legacy `EnemyManager` Instantiates 7 Unused Multi-Mesh Scene Groups in Every Session Alongside Orphaned Modules (`state.ts`, `types.ts`)

**Severity:** Low

**Confidence:** Confirmed

**Category:** Performance

**Location:**
- `src/game/enemies.ts` (lines 1–182)
- `src/game/boot.ts` (lines 8, 82–85, 150, 167–171, 652, 677–694, 793–801)
- `src/game/state.ts` (lines 1–42)
- `src/game/types.ts` (lines 1–42)

**Description:**
`boot.ts:150` instantiates `this.enemies = new EnemyManager(this.scene)`, pre-creating 7 `Enemy` groups (42 `THREE.Mesh` objects + 21 `MeshStandardMaterial`s) added to `this.scene`, and queries `this.enemies.targets(this.enemyTargets)` on every shot (`boot.ts:652`). Yet `this.enemies.reset()` and `this.enemies.update()` are **never called anywhere**, because `BotManager` (`ai/bot.ts`) replaced `EnemyManager`! Similarly, `src/game/state.ts` (`GameStateMachine`) and `src/game/types.ts` (`Pool`, `CameraRig`) have zero imports across the entire repository.

**Expected Behavior:**
Remove or cleanly archive superseded `EnemyManager` scene allocations and unused scaffold modules so only one opponent system owns scene meshes and raycast targets.

**Actual Behavior:**
Two parallel enemy implementations coexist in `boot.ts`, wasting scene objects, materials, and code maintenance surface.

**Root Cause:**
Incomplete migration from template `enemies.ts` to `ai/bot.ts`.

**Reproduction Steps:**
1. Search codebase for `this.enemies.reset` or `this.enemies.update` (0 matches) and imports of `./state` or `./types` (0 matches).

**Evidence:**
- `src/game/boot.ts:150, 652` vs zero calls to `enemies.reset` / `enemies.update`.

**Impact:**
Unnecessary memory/scene-graph overhead and developer confusion (`world.moveCircle` only worked for the dead `EnemyManager`, fooling the previous architecture audit into thinking AI wall collision worked!).

**Recommended Fix:**
Port `Enemy`'s superior visual mesh (limbs, vest, gun, hit-flash, death fall animation) and `world.moveCircle` / `lineOfSight` logic into `BotController`, then delete `enemies.ts`, `state.ts`, and `types.ts`.

**Regression Test:**
Verify `scene.children` contains zero unused hidden `Enemy` groups after `new Game()`.

---

### Bug ID: BUG-036

**Title:** Uncancelled `setTimeout` Timers in `AudioSystem.reload()`, Killfeed Cleanup, and Server Room Auto-Delete Survive Teardown

**Severity:** Low

**Confidence:** Confirmed

**Category:** Logic

**Location:**
- `src/game/audio.ts` (`reload`), line 78
- `src/game/boot.ts` (`onBotKilled` line 755; `onEnemyKilled` line 799)
- `server/index.ts` (`disconnect`), lines 250–256

**Description:**
1. `AudioSystem.reload()` (`audio.ts:78`) schedules `setTimeout(() => this.tone(...), 180)` without storing the timer handle; `dispose()` does not cancel it (though `this.tone` checks `if (this.disposed) return`, keeping the closure alive for 180ms).
2. `boot.ts:755, 799` schedule `setTimeout(() => item.remove(), 4200)` without clearing on `dispose()` or `beginMatch()`.
3. `server/index.ts:250–256` schedules a 10,000 ms `setTimeout` on empty room disconnect without `.unref()` or cancellation when a new player joins or when `httpServer.close()` shuts down (keeping Node event loop alive for up to 10s after server close, and broadcasting `room_closed` *after* `rooms.delete(roomCode)` to an already-empty room).

**Expected Behavior:**
Track disposable timers (or drive short delays from `Game.update(dt)` timers like `bannerTimer`/`hitTimer`, and `.unref()` / cancel server cleanup timers).

**Actual Behavior:**
Dangling timers outlive component/server teardown.

**Root Cause:**
Ad-hoc `setTimeout` usage instead of managed lifecycle timers.

**Reproduction Steps:**
1. Inspect `src/game/audio.ts:78`, `src/game/boot.ts:755`, and `server/index.ts:250–256`.

**Evidence:**
- Direct source inspection at cited lines.

**Impact:**
Minor timer retention and delayed Node process exit on shutdown.

**Recommended Fix:**
Track timer IDs in a `Set<ReturnType<typeof setTimeout>>` cleared on `dispose()` / server shutdown (or drive audio/killfeed expiry from simulation `dt`).

**Regression Test:**
Assert server process exits in `< 100ms` after a client disconnects and `httpServer.close()` is called.

---

### Bug ID: BUG-037

**Title:** Playwright Failure Artifacts (`test-results/`), Personal Conda Path (`environment.yml`), and Placeholder `"BE TO BE"` `README.md` Committed to Git

**Severity:** Low

**Confidence:** Confirmed

**Category:** Infrastructure

**Location:**
- `.gitignore`
- `test-results/` (6 tracked files)
- `environment.yml`, line 6 (`prefix: "D:\\collega active\\CR\\.conda"`)
- `README.md`, line 1 (`BE TO BE `)

**Description:**
1. `.gitignore` ignores `verification-shots` and `dist`, but omits `test-results/` and `playwright-report/`. Six failed Playwright artifacts are tracked in Git — running `npx playwright test` immediately deletes tracked files, dirtying `git status`!
2. `environment.yml` is an unrelated Jupyter/Conda file leaking a local developer filesystem path (`D:\collega active\CR\.conda`).
3. Root `README.md` was wiped in commit `74f6797 MOVE` to the 9-byte string `"BE TO BE "`.

**Expected Behavior:**
`.gitignore` excludes `test-results/`, `playwright-report/`, and `blob-report/`; unrelated personal Conda files are removed; `README.md` documents setup, scripts, controls, and architecture links.

**Actual Behavior:**
Running E2E tests mutates tracked Git files, developer workstation paths are committed, and root `README.md` is empty placeholder text.

**Root Cause:**
Unfiltered initial `git add` in commit `1c29e61` and accidental overwrite in `74f6797`.

**Reproduction Steps:**
1. Run `npx playwright test` then `git status --short` → tracked `test-results/*` files show as `D` (deleted) / `M` (modified).

**Evidence:**
- Observed directly during this audit (`git status` after running Playwright; restored via `git checkout -- test-results`).

**Impact:**
Dirty working trees on every E2E run and poor onboarding hygiene.

**Recommended Fix:**
`git rm -r --cached test-results environment.yml`, add `test-results/` and `playwright-report/` to `.gitignore`, and restore a proper root `README.md`.

**Regression Test:**
Verify `git ls-files test-results` returns empty output.

---

## Informational Findings (`BUG-038` – `BUG-040`)

### Bug ID: BUG-038

**Title:** Existing `docs/architecture/` Audit Inaccurately Certifies Solo Physics, Wall Collision, Bot LOS, and `verify-game.mjs` as "Completed & Verified"

**Severity:** Informational

**Confidence:** High confidence

**Category:** Infrastructure

**Location:**
- `docs/architecture/01_PROJECT_OVERVIEW.md`, lines 15–30, 69
- `docs/architecture/02_CURRENT_STATE_AUDIT.md`, lines 11–20, 184
- `docs/architecture/README.md`, lines 43, 55 (`"not a Git repository"` vs actual `.git` repo)
- `info.md`

**Description:**
The pre-existing `docs/architecture/` suite contains accurate identifications of `CRIT-1..3`, but makes several demonstrably false positive claims:
- Claims *"Single-player mode (complete)"* and *"Player movement is physics-driven (Rapier capsule); map collision additionally uses custom circle-vs-AABB sliding (`world.ts:moveCircle`)"* — whereas the player actually falls straight through the floor (`BUG-002`) and `moveCircle` is never called for the player or bots!
- Claims `F6: Wall collision + LOS for AI — ✅ Done (ai/bot.ts)` — whereas `ai/bot.ts` never reads `world` or `raycaster` (`BUG-014`)!
- Claims `W5: verify-game.mjs` works — whereas `verify-game.mjs` exits code 1 due to `pistol/model.glb` 404 (`BUG-021`)!
- Claims *"not a Git repository"* — whereas `.git` exists with 3 commits.

**Expected Behavior:**
Architecture documentation must reflect verified runtime truth so engineers do not build on broken assumptions.

**Actual Behavior:**
Engineers reading `docs/architecture/` are misled into believing single-player physics, AI collision/LOS, and smoke verification are healthy.

**Root Cause:**
Static assumption that presence of helper methods (`moveCircle`, `lineOfSight`, `addWallCollider`) implied they were wired into `boot.ts` and `bot.ts`.

**Reproduction Steps:**
1. Compare `docs/architecture/01_PROJECT_OVERVIEW.md:19–20, 69` against `docs/audit/EXECUTION_RESULTS.md`.

**Evidence:**
- `verification-shots/02-gameplay.png`, `browser-physics-and-ui.mjs`, and `tsc --noUnusedLocals`.

**Impact:**
Misdirects engineering effort away from broken solo fundamentals.

**Recommended Fix:**
Treat `docs/audit/` as the authoritative technical baseline and update `docs/architecture/01` & `02` after P0/P1 fixes land.

**Regression Test:**
Require live automated gameplay checks (`verify-game.mjs` with floor/wall/combat assertions) before marking any subsystem ✅ in docs.

---

### Bug ID: BUG-039

**Title:** Unconditional Production Exposure of Test/Cheat Globals (`window.__gameTest`, `window.__networkClient`) and Unverified Weapon Asset License

**Severity:** Informational

**Confidence:** High confidence

**Category:** Security

**Location:**
- `src/game/boot.ts`, lines 181–196
- `src/game/net/client.ts`, lines 223–225
- `CREDITS.md`, lines 11–12

**Description:**
1. `window.__gameTest` (`winRound()`, `end(true)`, `target()`) and `window.__networkClient` are exposed unconditionally in production bundles without gating on `import.meta.env.DEV`. Any user can call `window.__gameTest.winRound()` or `window.__gameTest.end(true)` in DevTools (corrupting local `highScore` or interfering with UI state).
2. `CREDITS.md` explicitly states regarding `rifle/model.glb` and `sniper/model.glb`: *"The source packages did not declare a separate CC license for the display geometry. Their included THREE-LICENSE.txt covers the Three.js runtime code, not a claim about the geometry's license."* And no top-level `LICENSE` file exists in the repo.

**Expected Behavior:**
Gate test/automation globals behind `import.meta.env.DEV || import.meta.env.MODE === "test"`, and verify/replace third-party 3D weapon geometry with explicitly licensed assets before commercial/public distribution.

**Actual Behavior:**
Debug/cheat hooks ship in `dist/` and weapon GLB redistribution rights are legally unconfirmed.

**Root Cause:**
Convenience hooks for `verify-game.mjs` / Playwright left unguarded; third-party design assets imported without explicit geometry license metadata.

**Reproduction Steps:**
1. Build production (`npm run build`), open `dist/`, run `Object.keys(window.__gameTest)` in console.

**Evidence:**
- `src/game/boot.ts:189`, `src/game/net/client.ts:225`, `CREDITS.md:11–12`.

**Impact:**
Trivial client-side solo score manipulation + potential IP licensing block on public release.

**Recommended Fix:**
Guard debug hooks behind an env flag and confirm/replace GLB asset licenses prior to public release.

**Regression Test:**
Build production with default flags and assert `window.__gameTest === undefined` unless `VITE_E2E_HOOKS=true`.

---

### Bug ID: BUG-040

**Title:** Ephemeral Single-Process Server State Without Persistence, Authentication, Session Reclaim Tokens, Health Endpoint, or Graceful Shutdown

**Severity:** Informational

**Confidence:** High confidence

**Category:** Infrastructure

**Location:**
- `server/index.ts`, lines 30, 81–83, 729–795

**Description:**
`server/index.ts` stores all rooms and player state in process-local `Map`s, binds player identity strictly to transient `socket.id` (no auth or reconnect session token so Socket.IO's automatic reconnect creates a brand-new `socket.id` unable to rejoin an `"in_progress"` match), exposes no HTTP health-check route (`GET /` returns 404 from bare `createServer()`), and registers no `SIGTERM`/`SIGINT` handler to clear the 30 Hz `setInterval` and drain sockets cleanly.

**Expected Behavior:**
For production deployment: expose `GET /healthz` returning `200 OK`, issue an opaque per-player `reconnectToken` on `room_created`/`room_joined` so transient disconnects can reclaim their `RoomPlayer` slot, and handle `SIGTERM`/`SIGINT` by clearing the tick `Interval` and closing `io` + `httpServer`.

**Actual Behavior:**
Any 2-second Wi-Fi blip permanently kicks a player from an active match (`"Match already in progress"` on rejoin), bare HTTP probes get no health response, and container restarts abruptly drop connections.

**Root Cause:**
Prototype single-file server architecture without operational lifecycle hooks.

**Reproduction Steps:**
1. `curl -i http://localhost:3001/healthz` → hangs or returns 404/default Node response; brief socket disconnect + auto-reconnect gets a new `socket.id` outside the room.

**Evidence:**
- `server/index.ts:30`: `const httpServer = createServer();` (no request listener), `line 282`: `const playerId = socket.id;`, `line 729`: unstored `setInterval(...)`.

**Impact:**
Fragile multiplayer sessions over real-world networks and poor container orchestrator integration.

**Recommended Fix:**
Add `/healthz` handler to `createServer`, store `const tickTimer = setInterval(...)` and clear it on `SIGTERM`/`SIGINT`, and issue signed/random session tokens allowing a reconnecting socket to rebind `socketToPlayerId` within 30 seconds.

**Regression Test:**
Simulate socket disconnect + reconnect with valid `reconnectToken` during an `"in_progress"` match and assert player resumes control of their existing `RoomPlayer`.
