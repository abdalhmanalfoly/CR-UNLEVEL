# INTEGRATION AND COMMUNICATION AUDIT

This document traces every cross-module and cross-process boundary in SANDLINE, documenting contract mismatches, dropped events, coordinate inversions, and broken assumptions.

---

## 1. Integration Boundary Map

| Boundary | Producer | Consumer | Transport / Mechanism | Health |
|---|---|---|---|---|
| **B1:** URL / Shell ↔ Game Boot | `src/pages/Home.tsx` | `src/game/boot.ts` (`startGame`) | Imperative function call + DOM IDs | **Broken** (`BUG-003`, `BUG-019`) |
| **B2:** Game Core ↔ Physics Engine | `src/game/boot.ts` + `world.ts` | `src/game/systems/collision.ts` (Rapier) | Module-singleton async calls | **Critically Broken** (`BUG-002`, `BUG-003`, `BUG-011`, `BUG-022`) |
| **B3:** Game Core ↔ Solo Subsystems | `src/game/boot.ts` | `round.ts`, `economy.ts`, `weapons.ts`, `ai/bot.ts` | Direct method calls + callbacks + bracket private access | **Critically Broken** (`BUG-004`, `BUG-012`, `BUG-013`, `BUG-014`) |
| **B4:** `Game` ↔ `NetworkClient` | `src/game/boot.ts` | `src/game/net/client.ts` | Singleton callback properties (`on*`) | **Critically Broken** (`BUG-010`, `BUG-031`) |
| **B5:** Client ↔ Server Protocol | `src/game/net/client.ts` | `server/index.ts` | Socket.IO `"message"` JSON envelope | **Critically Broken** (`BUG-001`, `BUG-005`–`BUG-010`, `BUG-015`–`BUG-017`, `BUG-025`) |
| **B6:** Build / Test Harness ↔ App | `playwright.config.ts`, `verify-game.mjs` | `dist/`, `server/index.ts`, `window.__*` | HTTP static server + Chromium + WS | **Broken** (`BUG-020`, `BUG-021`, `BUG-027`, `BUG-030`) |

---

## 2. Client ↔ Server Protocol Contract Audit (`src/shared/types.ts` vs `client.ts` vs `server/index.ts` vs `boot.ts`)

### 2.1 Complete Message Audit Table

| Message `type` | Dir | Emitted By | Handled By | Contract Defects Discovered |
|---|---|---|---|---|
| `create_room` | C→S | `client.ts:169` | `server/index.ts:267` | `maxPlayers` (`0`, `NaN`, `1e9`) & string lengths unvalidated (`BUG-017`) |
| `join_room` | C→S | `client.ts:173` | `server/index.ts:342` | Disconnected ghost players count toward `maxPlayers` (`BUG-026`) |
| `leave_room` | C→S | `client.ts:177` | `server/index.ts:409` | Does not delete empty `"in_progress"` rooms (`BUG-007`); `multiplayer.test.ts:185` passes undocumented `roomCode` prop |
| `set_ready` | C→S | `client.ts:181` | `server/index.ts:440` | No UI button calls `setReady`; allowed during `"in_progress"`; `ready` boolean unvalidated |
| `set_team` | C→S | `client.ts:185` | `server/index.ts:454` | No UI calls `setTeam`; arbitrary strings (`"spectator"`) bypass team balance check (`BUG-017`) |
| `start_match` | C→S | `client.ts:189` | `server/index.ts:479` | No UI button calls `startMatch` (`BUG-010`) |
| `player_input` | C→S | `boot.ts:923` | `server/index.ts:499` | Sent at 60 Hz (`BUG-028`); `reload` always `false` (`BUG-010`); diagonal `W+D` rejected (`BUG-015`); reversed forward / zero strafe (`BUG-015`); `NaN` god-mode (`BUG-009`); free `switchWeapon` cheat (`BUG-008`) |
| `purchase` | C→S | `client.ts:201` | `server/index.ts:676` | **Zero callers in client** (`boot.ts:buy()` never calls `networkClient.purchase()`, `BUG-010`); `item: "toString"` corrupts credits to `NaN` (`BUG-008`) |
| `chat` | C→S | *(none)* | **Unhandled** | Defined in `shared/types.ts:82`, rejected by server as `"Unknown message type"` (`BUG-025`) |
| `connection_status` | S→C | `server:206` | `client.ts:158` | `boot.ts` never subscribes to `onConnectionStatus` |
| `room_created` | S→C | `server:329` | `client.ts:95` | **`client.ts` fails to set `this.playerId` & `this.roomCode`** (`BUG-010`) |
| `room_joined` | S→C | `server:394` | `client.ts:98` | Works on joiner, but `spawnRemotePlayer` places peers at `(0, 1.68, 0)` (`BUG-010`) |
| `player_list` | S→C | `server:156` | `client.ts:107` | **`boot.ts` never sets `onPlayerList`** — host never sees joining players until `match_start`! |
| `player_joined` | S→C | **Never emitted** | `boot.ts:227` | **`boot.ts` listens for `onPlayerJoined`, while server ONLY emits `player_list`!** (`BUG-025`) |
| `player_left` | S→C | `server:238, 417` | `boot.ts:230` | Removes mesh without disposing geometry/material (`BUG-031`) |
| `player_updated` | S→C | `server:533` | `boot.ts:237` | Local player ignores server corrections (`if (playerId === this.myPlayerId) return`), causing unbounded client/server position drift; `NaN` serialized as `null` (`BUG-009`) |
| `host_changed` | S→C | `server:244, 423` | `client.ts:119` | `boot.ts` never subscribes to `onHostChanged` |
| `room_closed` | S→C | `server:254` | `client.ts:122` | `boot.ts` never subscribes to `onRoomClosed`; emitted *after* empty room has 0 sockets (`BUG-036`) |
| `room_list` | S→C | `server:151` | `client.ts:125` | `boot.ts` never subscribes; leaks all private `roomCode`s globally (`BUG-017`) |
| `match_start` | S→C | `server:191` | `boot.ts:248` | Ignores local spawn coordinates, ignores `roundState` (`"buy"`), ignores `teamScores`, leaves `roundManager.state === "menu"` (`BUG-010`) |
| `round_state` | S→C | `server:628, 736, 746` | `boot.ts:314` | Ignores `state` and `teamScores`; violates encapsulation via `this.roundManager["round"]` (`BUG-010`) |
| `player_spawned` | S→C | **Never emitted** | `boot.ts:274` | `boot.ts` puts local spawn teleportation inside `onPlayerSpawned`, which the server **never emits** (`BUG-010`, `BUG-025`)! |
| `player_died` | S→C | `server:606` | `boot.ts:295` | Local victim sets `this.health = 0`, but stays able to move/send inputs client-side until respawn |
| `player_respawned` | S→C | `server:775` | `boot.ts:334` | Resets weapon to `"pistol"` without updating 3D `weaponModels` visibility |
| `shoot_validated` | S→C | `server:638, 648` | `boot.ts:303` | Does not render remote gunfire tracers/audio for other players' shots |
| `reloaded` | S→C | `server:668` | `client.ts:145` | **`boot.ts` never subscribes to `onReloaded`**, and client never sends `reload: true` (`BUG-010`) |
| `weapon_switched` | S→C | `server:553, 712` | `boot.ts:318` | Updates `this.currentWeapon` without syncing `this.weaponSystem.equip(weapon)` (`getCurrentAmmo()` reads wrong weapon!) |
| `score_update` | S→C | `server:613, 694, 717, 781` | `boot.ts:327` | `NaN` credits arrive as `null` (`BUG-008`); victim death count delayed 3s until respawn (`BUG-025`) |
| `match_over` | S→C | **Never emitted** | `client.ts:154` | Server never finishes matches (`BUG-006`) and `boot.ts` never subscribes to `onMatchOver` (`BUG-025`) |
| `error` | S→C | `server:220, ...` | `client.ts:104` | `boot.ts` never subscribes to `onError` — all server rejections fail silently in the browser! |

---

## 3. Coordinate System & Units Mismatches Across Modules

One of the deepest systemic issues in SANDLINE is that **four modules disagree on coordinate conventions**:

1. **Vertical Origin (`Y` axis):**
   - `World.floor` sits at `y = 0`.
   - `BotController` (`bot.ts:124`) places `group.position.y = 0` (foot origin; head at `y = 1.82`).
   - `startGame` (`boot.ts:1062`) and `server/index.ts:175` spawn the player at `y = 1.68` (`PLAYER_HEIGHT`).
   - `Game.updateCamera` (`boot.ts:953`) adds `PLAYER_EYE_HEIGHT` (`1.62`) on top of `pos.y` → **`y = 3.30 m`**!
   - `Game.fire` (`boot.ts:638`) uses `pos.y - 0.03` → **`y = 1.65 m`** (`1.65 m` below camera, `BUG-022`)!
   - `server/index.ts:572, 585` uses `shooter.y + 1.62 = 3.30` vs `target.y + 0.8 = 2.48` → `toTarget.y = -0.82`, making `headshot = toTarget.y > 0` impossible (`BUG-016`)!
2. **Horizontal Movement Frame (`X/Z` & `yaw`):**
   - `boot.ts:893–898` and `server/index.ts:573` define forward at `yaw = 0` as **`(0, 0, -1)`** (`-sin(yaw), -cos(yaw)`) and right as **`(+1, 0, 0)`** (`cos(yaw), -sin(yaw)`).
   - `server/index.ts:526–527` (`handlePlayerInput`) defines movement as `dx = sin(yaw) * moveX * dist, dz = cos(yaw) * moveZ * dist` — moving **`(0, 0, +1)`** on forward (`180°` reversed) and **`(0, 0, 0)`** on right strafe at `yaw = 0` (`BUG-015`)!
   - Furthermore, remote player yaw interpolation (`boot.ts:939`: `rp.interpolatedRotation += (rp.rotation - rp.interpolatedRotation) * ...`) uses naive linear interpolation instead of shortest-angle wrapping (`±π`), causing remote avatars to spin `360°` when crossing `±π` (though `yaw` itself grows unboundedly without wrapping).
3. **Spawn Coordinate Duplication:**
   - `server/index.ts:168–169` hardcodes `attackerSpawns` and `defenderSpawns` arrays in `startMatch()` while importing `ATTACKER_SPAWNS` and `DEFENDER_SPAWNS` from `src/game/config.ts` at line 20 for respawns (`line 761`). And Solo `World.playerSpawn` is `(0, 1.68, 13.5)` (`world.ts:15`), which isn't in `ATTACKER_SPAWNS` at all.

---

## 4. End-to-End Critical Workflow Traces (Phase 9)

### Workflow 1: Solo Match Start → Shoot Enemy → Complete Round → Buy Loadout → Next Round
1. **Trigger:** User clicks `#start-btn` (`Space`) on `#title-screen`.
2. **Components:** `Home.tsx` DOM → `boot.ts:beginMatch()` → `RoundManager.startMatch()` → `BotManager.spawnBot()` → `collision.ts:setPlayerPosition()`.
3. **Failure Points Hit Immediately:**
   - `beginMatch()` overwrites `mode = "buy"` with `mode = "playing"` while `RoundManager` stays in `"buy"` (20s) → `"freeze"` (75s) (`BUG-004`, `BUG-012`).
   - Rapier has no floor collider → player free-falls below `y = 0` (`BUG-002`).
   - Clicking LMB aborts at `boot.ts:630` (`stateName !== "active"`).
   - Even if round ends, `RoundManager` jumps from Round 1 → `sideSwitch` → **Round 3** (`BUG-012`), grants `$0` round reward (`BUG-013`), wipes purchased armor to `0` on `beginRound()` (`BUG-013`), refunds spent money on the next kill (`BUG-013`), and leaves Round-1 dead bots `100..103` in `BotManager.bots` so Round-3 bots `100..103` cannot take damage (`BUG-014`).
4. **Recovery Behavior:** None — clicking `#restart-btn` from Pause (`boot.ts:402`) calls `beginMatch()` **without** calling `botManager.dispose()`, stacking duplicate bots on top of surviving bots!

### Workflow 2: Two-Player Multiplayer Match (`?mp=1`)
1. **Trigger:** Host opens `/?mp=1&name=Alpha`; Joiner opens `/?mp=1&name=Beta&room=CODE`.
2. **Failure Points Hit:**
   - Default `serverUrl` is `localhost:31337` while `dev:server` listens on `3001` (`BUG-019`) → `connect_error` (silently swallowed because `boot.ts` has no `onError` handler!).
   - With `&server=http://localhost:3001`: Host creates room, `roomCode` is leaked globally to all sockets (`BUG-017`), and `networkClient.myPlayerId` stays `null` (`BUG-010`).
   - Neither player has any UI button to ready up or start the match (`Home.tsx` renders the solo title screen!).
   - Even if scripted via `window.__networkClient`: on `match_start`, neither player is moved to their spawn (`BUG-010`), `fire()` produces no visual/audio feedback (`stateName === "menu"`, `BUG-010`), pressing `W+D` errors with `"Invalid movement"` (`BUG-015`), pressing `W` moves backward on server (`BUG-015`), pressing `R` never sends `reload: true` (`BUG-010`), rifle/pistol shots heal injured targets instead of accumulating (`BUG-005`), and after a sniper kill ends Round 1, the match hangs in `"ending"` forever (`BUG-006`) and leaves an immortal zombie room (`BUG-007`).
