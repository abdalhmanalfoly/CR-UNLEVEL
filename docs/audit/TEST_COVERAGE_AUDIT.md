# TEST COVERAGE AUDIT

## 1. Existing Test Infrastructure Overview

| Suite / Script | Runner | Files | Claimed Status | Actual Audit Status |
|---|---|---|---|---|
| Unit tests | Vitest (`node`) | `src/game/systems/systems.test.ts` (26 tests) | Passing | **Passes (26/26), severe blind spots** |
| Server Socket integration | Vitest (`node`) | `src/game/net/multiplayer.test.ts` (6 tests), `multiplayer2.test.ts` (2 tests) | Passing | **Passes (8/8), masks Critical bugs & includes 1 vacuous 0-assertion test (`BUG-030`)** |
| Smoke verification script | Node + Playwright | `scripts/verify-game.mjs` | Claimed passing in `02_CURRENT_STATE_AUDIT.md` | **FAILS (Exit Code 1)** due to `pistol/model.glb` 404 (`BUG-021`) & misses floor free-fall (`BUG-002`)! |
| Browser E2E suite | `@playwright/test` | `tests/multiplayer.e2e.ts` (2 tests) | Failing (artifacts committed) | **FAILS 100% (Exit Code 1)** due to 4 distinct bugs (`BUG-020`) |
| Static Type Check | `tsc -b` | `tsconfig.json` | Passing | **Passes**, but omits `tsconfig.server.json` (`BUG-027`), `tests/`, `scripts/`, and disables `noUnusedLocals` |

---

## 2. How 34/34 Passing Vitest Tests Missed Critical Bugs `BUG-001`–`BUG-017`

A central question of Phase 8 is: **why did `npm test` pass 34/34 tests while both Solo and Multiplayer were fundamentally broken?**

### 2.1 `systems.test.ts` Masked `RoundManager` Bugs via Unrealistic `0.01s` Config Overrides
- In `systems.test.ts:65`:
  ```ts
  const rm = new RoundManager({ buyTime: 0.01, freezeTime: 0.01, roundTime: 0.01 });
  rm.startMatch();
  rm.update(0.02); // buy -> freeze
  rm.update(0.02); // freeze -> active
  ```
  Because the test set `roundTime: 0.01` **equal** to `freezeTime: 0.01` and stepped by `0.02`, it completely masked `BUG-012` (`round.ts:119` assigning `this.roundTimer = this.config.roundTime` = **75s** instead of `freezeTime` = **3s**)!
- Furthermore, **zero tests in `systems.test.ts` ever advanced past Round 1** (`ending` → `nextRound()` → `sideSwitch` → `nextRound()`), leaving the Round-2 skip bug (`1 → 3`, `BUG-012`) completely untested.

### 2.2 `multiplayer2.test.ts` Accidentally Exploited Two Bugs to Mask a Third Bug
- In `multiplayer2.test.ts:210–226`, the combat test:
  1. Switched directly to `"sniper"` via `switchWeapon: "sniper"` without purchasing it (**exploiting `BUG-008`**!).
  2. Fired immediately during the `"buy"` phase across the entire map through walls (**exploiting `BUG-016`**!).
  3. Used the Sniper (`damage = 110 >= 100`), which is the **only weapon in the game** capable of killing in 1 body shot — completely masking **`BUG-005`** (multi-hit damage resets from `100` and heals injured players on Pistol, Rifle, SMG, Shotgun, and Knife)!

### 2.3 `multiplayer.test.ts` Bypassed `NetworkClient` and Contained a Vacuous Disconnect Test
- Both `multiplayer.test.ts` and `multiplayer2.test.ts` implemented a custom `class TestClient` wrapping raw `socket.io-client` rather than testing `src/game/net/client.ts` (`NetworkClient`). As a result, `NetworkClient` had **0% test coverage**, hiding `BUG-010` (`myPlayerId === null` on `room_created`).
- `multiplayer.test.ts:139` tested `moveZ: 1, yaw: 0.5` and asserted only `Math.hypot(x, z) > 0` — never checking movement **sign/direction** (missing `BUG-015` reversed forward & broken strafe) and never testing diagonal `moveX: 1, moveZ: 1` (missing `"Invalid movement"` rejection, `BUG-015`).
- `multiplayer.test.ts:190–198` (`"disconnecting a client removes or marks that player correctly"`) awaited a 6,000 ms timeout **before** calling `a.disconnect()`, resolving `left = null` and skipping `if (left) expect(...)` (`BUG-030`).

### 2.4 `verify-game.mjs` Checked Only `dx` and `dz`, Never `dy`!
- `scripts/verify-game.mjs:199–202` checked `dW.dz < -0.05` (pressing `W` decreases `z`) and `dD.dx > 0.05` (pressing `D` increases `x`), **never checking `playerPos.y`**! Because Rapier applies horizontal linear velocity `vx, vz` even while the player is free-falling to `y = -15m` through the missing floor (`BUG-002`), `dW.dz` and `dD.dx` passed while the camera was literally in empty void beneath the map (`verification-shots/02-gameplay.png`)!

---

## 3. Untested Modules (`0%` Automated Unit/Integration Coverage)

| Module | Lines | Existing Test Coverage | Bugs Found in Untested Module |
|---|---:|---|---|
| `src/game/boot.ts` | 1,064 | **0%** (cannot even be imported in Vitest due to `BUG-027`) | `BUG-002`, `BUG-004`, `BUG-010`, `BUG-013`, `BUG-014`, `BUG-022`, `BUG-023`, `BUG-024`, `BUG-028`, `BUG-031`, `BUG-032`, `BUG-034`, `BUG-036` |
| `src/game/ai/bot.ts` | 436 | **0%** | `BUG-014`, `BUG-032` |
| `src/game/net/client.ts` | 226 | **0%** (bypassed by `TestClient`) | `BUG-010`, `BUG-031`, `BUG-039` |
| `src/game/systems/collision.ts` | 163 | **0%** (crashes Vitest ESM loader, `BUG-027`) | `BUG-002`, `BUG-003`, `BUG-011` |
| `src/game/input.ts` | 175 | **0%** | `BUG-015` (unnormalized diagonal interaction) |
| `src/game/world.ts` | 171 | **0%** | `BUG-002` (visual-only floor/walls) |
| `src/game/enemies.ts` | 182 | **0%** | `BUG-035` (dead legacy code) |
| `src/game/audio.ts` | 90 | **0%** | `BUG-036` |
| `src/game/effects.ts` | 83 | **0%** | Particle pool cap discrepancy |
| `src/pages/Home.tsx` | 89 | **0%** (Playwright E2E broken, `BUG-020`) | `BUG-003`, `BUG-013`, `BUG-019`, `BUG-033` |

**Summary:** Out of **2,679 LOC** in `src/` (excluding tests & types), only **652 LOC** (`damage.ts`, `round.ts`, `economy.ts`, `weapons.ts`, `team.ts` — **24.3%**) had any Vitest coverage at all, while **75.7%** of client source had **0%** test coverage.

---

## 4. Missing Edge-Case & Adversarial Coverage Added in `docs/audit/repro/`

During this audit, we authored **3 isolated verification files** under `docs/audit/repro/` covering:
- **Null / Malformed / Missing-field payloads:** `null` message (`BUG-001`), missing `moveX` → `NaN` (`BUG-009`), prototype property `"toString"` (`BUG-008`), invalid `team: "spectator"` and `maxPlayers: 0` (`BUG-017`).
- **Multi-hit non-lethal weapon sequences:** Rifle (`34`) + SMG (`26`) proving health regression/healing (`BUG-005`) and 12× Pistol torso non-kill (`BUG-005`).
- **Full-duration realistic state transitions:** `20s` buy → `75s` freeze (`BUG-012`) and Round 1 → `sideSwitch` → Round 3 skip (`BUG-012`).
- **Cross-round state & bot lifecycle:** Killing Round-1 bot `100`, spawning Round-2 bot `100`, proving invincibility (`BUG-014`), plus LOS wall-penetration (`BUG-014`).
- **Live Headless Browser Physics & Economy:** Floor free-fall (`y = -15.74`), mid-air jetpack (`Space`), wall noclip (`z = 20.33`), armor wipe (`50 → 0`), and spent credit refund (`+$650` phantom refund, `BUG-013`).
