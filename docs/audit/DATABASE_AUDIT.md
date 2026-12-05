# DATABASE AND DATA INTEGRITY AUDIT

## 1. Persistence Architecture Overview

SANDLINE intentionally contains **no relational or document database** (no PostgreSQL/MySQL/SQLite/Redis/Prisma/Drizzle schemas or migrations exist anywhere in the repository). State is persisted and managed across two layers:

1. **Authoritative Server In-Memory State (`server/index.ts:81–83`):**
   - `rooms: Map<string, Room>` (keyed by 6-char `roomCode`)
   - `socketToRoom: Map<string, string>` (keyed by `socket.id`)
   - `socketToPlayerId: Map<string, string>` (keyed by `socket.id`)
2. **Browser `localStorage` (`src/game/storage.ts` & `src/game/audio.ts`):**
   - `game.highScore` (`number`, JSON-serialized via `storage.ts:6, 34`)
   - `game.muted` (`"1"` | `"0"`, raw string via `audio.ts:2–6`)
3. **Client Subsystem Runtime Ledgers (`src/game/boot.ts`, `economy.ts`, `weapons.ts`, `round.ts`, `team.ts`):**
   - In-memory state machines and counters maintained per match/round.

Even without a traditional SQL engine, **severe data-integrity, referential-consistency, state-corruption, and lifecycle-leak defects** were uncovered across these state stores.

---

## 2. Server In-Memory Data Model & Integrity Defects

### 2.1 Referential & Lifecycle Leaks (`rooms`, `Room.players`)
| Invariant | Expected | Actual Behavior | Bug ID |
|---|---|---|---|
| Empty room deletion | Rooms with `0` active players are deleted from `rooms` | `handleLeaveRoom` (`line 427`) and `disconnect` (`line 249`) guard deletion with `room.status !== "in_progress"`. Since `in_progress` never ends (`BUG-006`), **100% of started rooms leak forever** | `BUG-007` |
| Disconnected player cleanup | Disconnected sockets without session reclaim are purged from `room.players` | `disconnect` (`lines 233–237`) deletes `socketToPlayerId` and `socketToRoom`, leaving an orphaned `RoomPlayer` (`disconnectedAt !== null`) permanently inside `room.players`! | `BUG-026` |
| Capacity constraint | `activePlayers < maxPlayers` and `2 <= maxPlayers <= 10` | `handleJoinRoom` checks `room.players.size >= room.maxPlayers` (counting orphaned disconnected players!), and `maxPlayers` accepts `0`, `-1`, `NaN`, or `1e9` | `BUG-017`, `BUG-026` |
| Host foreign key (`room.hostId`) | `room.hostId` always references an active connected `RoomPlayer` in `room.players` | If host disconnects while `room.status === "in_progress"` (`line 240`), `room.hostId` is never updated and dangles on the dead `socket.id` forever | `BUG-026` |
| Activity TTL (`room.lastActivity`) | Stale rooms expire after inactivity timeout | `lastActivity` is updated in 3 places (`lines 291, 450, 475`) and **never read** anywhere | `BUG-007` |

### 2.2 Numeric Domain Corruption (`NaN` Poisoning)
Because JavaScript `Map` objects enforce zero column types or `CHECK` constraints (unlike a relational schema `CHECK (credits >= 0 AND health BETWEEN 0 AND 100)`), unvalidated arithmetic corrupts entity fields in place:
1. **`RoomPlayer.credits = NaN` (`BUG-008`):** `{ type: "purchase", item: "toString" }` executes `p.credits -= undefined` → `NaN`. Over JSON (`S2CScoreUpdate`), `NaN` serializes to `null`, breaking client `this.credits.toLocaleString()` (`TypeError: Cannot read properties of null` if ever triggered when `credits` becomes `null` on client!).
2. **`RoomPlayer.position = { x: NaN, y: 1.68, z: NaN }` (`BUG-009`):** Missing `moveX`/`moveZ` poisons `x` and `z` to `NaN` (`null` in JSON), permanently corrupting spatial queries against that player.
3. **`RoomPlayer.health` Non-Monotonic Healing (`BUG-005`):** Assigning `hitTarget.health = 100 - finalDamage` violates damage monotonicity, overwriting prior damage history on every hit.
4. **`Room.roundTimer` Unbounded Negative Drift (`BUG-006`):** In `"active"` and `"ending"` states, `room.roundTimer -= 1 / TICK_RATE` decrements into `-Infinity` indefinitely at 30 Hz.

### 2.3 Missing Multi-Entity Atomicity & Inventory State
- `RoomPlayer` stores only scalar `weapon: WeaponId`, `ammo: number`, `reserve: number` — **losing previous weapon ownership and magazine counts** whenever a player buys or switches weapons (`BUG-008`, `BUG-025`).
- No transactional rollback or total-loss recovery exists: a single uncaught exception (`BUG-001`) destroys 100% of in-memory rooms instantaneously (`BUG-040`).

---

## 3. Client State Split-Brain & Desynchronization Bugs

A recurring root cause in `src/game/` is **duplicate sources of truth** for the same domain state without transactional synchronization:

| Domain Concept | Copy A | Copy B | Resulting Data Corruption |
|---|---|---|---|
| Player Credits | `Game.credits` (`boot.ts:103`) | `EconomyManager.attackerCredits` (`economy.ts:29`) | `buy()` decrements `Game.credits` only; `onBotKilled()` overwrites `Game.credits = economy.getCredits("attackers")`, **refunding all prior purchases** (`BUG-013`) |
| Equipped Weapon | `Game.currentWeapon` (`boot.ts:108`) | `WeaponSystem.currentWeapon` (`weapons.ts:45`) | `resetPlayerState()` sets `Game.currentWeapon = "pistol"` without calling `weaponSystem.equip("pistol")`, causing Pistol shots to consume Rifle's 30-round magazine (`BUG-013`) |
| Armor Ownership | `Game.armor` (`boot.ts:101`) | `WeaponSystem.equipment.armor.owned` (`weapons.ts:41`) | `resetPlayerState()` wipes `Game.armor = 0` while `armor.owned` remains `true`, blocking re-purchase for the entire match (`BUG-013`) |
| UI Mode vs Round Phase | `Game.mode` (`boot.ts:96`) | `RoundManager.state` (`round.ts:44`) | `beginMatch()` sets `Game.mode = "playing"` while `RoundManager.state` is `"buy"` (`BUG-004`); in MP, `RoundManager.state` stays `"menu"` permanently (`BUG-010`) |
| Bot Identity | `mesh.userData.botId` (`100..106`) | `BotManager.bots: BotController[]` | Un-disposed dead Round-1 bots share IDs `100..103` with live Round-2/3 bots; `bots.find()` resolves the dead record (`BUG-014`) |

---

## 4. Browser `localStorage` Audit (`src/game/storage.ts` & `src/game/audio.ts`)

1. **Key Namespace Collision Risk:** `storage.ts` uses generic prefix `"game."` (`"game.highScore"`), and `audio.ts` uses `"game.muted"`. On shared origins (e.g. GitHub Pages `username.github.io/subpath-a` vs `/subpath-b`), multiple apps built from the `game-3d` template overwrite each other's `game.highScore` and `game.muted` keys.
2. **Unvalidated Deserialization (`storage.ts:12`):** `JSON.parse(raw) as T` does not validate runtime type: if `localStorage.setItem("game.highScore", '{"bad":1}')` or `"null"` is stored, `highScore.get()` returns an object or `null` instead of `number` (`0`).
3. **Dead Write (`boot.ts:575`):** `if (this.kills > highScore.get()) highScore.set(this.kills)` persists the best kill count, but **no UI element in `Home.tsx` or `boot.ts` ever displays `highScore.get()`**.
4. **Defensive Error Handling (Pass):** Both `storage.ts` and `audio.ts` wrap `localStorage.getItem`/`setItem` in `try/catch`, degrading gracefully in Safari Private Browsing / sandboxed iframes without throwing.
