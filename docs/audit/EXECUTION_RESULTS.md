# EXECUTION RESULTS

Every command, exit code, and output recorded below was **actually executed** against the repository at commit `98426de` on Windows (`Node.js v24.12.0`, `git 2.56.1.windows.1`). Nothing was simulated or extrapolated.

---

## 1. Dependency Installation (`npm ci`)

- **Command:** `npm.cmd ci --no-audit --no-fund`
- **Exit Code:** `0`
- **Actual Result:**
  ```text
  added 191 packages in 41s
  ```
  *(Note: `package-lock.json` unmodified; exact locked dependency tree installed.)*

---

## 2. Static TypeScript Checks (`tsc`)

### 2.1 Client & Node Configs (`tsconfig.app.json` + `tsconfig.node.json`)
- **Command:** `node ./node_modules/typescript/bin/tsc -p tsconfig.app.json --noEmit --incremental false --pretty false` and `tsc -p tsconfig.node.json --noEmit --incremental false --pretty false`
- **Exit Code:** `0` (`APP_EXIT=0`, `NODE_EXIT=0`)
- **Observation:** Passes cleanly with `noUnusedLocals: false`.

### 2.2 Server TypeScript Config Inspection & Emit Test (`tsconfig.server.json` — `BUG-027`)
- **Command:** `node ./node_modules/typescript/bin/tsc -p tsconfig.server.json --showConfig`
- **Exit Code:** `0`
- **Actual Result:** `"files": ["./server/index.ts"]` — `"../src/shared/types.ts"` in `"include"` resolved outside the repository root and matched zero files; `"noEmit": true` and `"allowImportingTsExtensions": true` were inherited from `tsconfig.node.json`.
- **Command:** `node ./node_modules/typescript/bin/tsc -p tsconfig.server.json --noEmit false --outDir "<scratch>/srv-out" --pretty false`
- **Exit Code:** `2` (**FAILED**)
- **Actual Output:**
  ```text
  tsconfig.server.json(3,3): error TS5096: Option 'allowImportingTsExtensions' can only be used when either 'noEmit' or 'emitDeclarationOnly' is set.
  ```

### 2.3 Unused Locals Diagnostic Check (`--noUnusedLocals`)
- **Command:** `node ./node_modules/typescript/bin/tsc -p tsconfig.app.json --noEmit --incremental false --noUnusedLocals --pretty false`
- **Exit Code:** `2` (**55 unused declarations**)
- **Key Functional Signals Surfaced:**
  - `src/game/ai/bot.ts(62,20): error TS6133: 'world' is declared but its value is never read.`
  - `src/game/ai/bot.ts(63,20): error TS6133: 'raycaster' is declared but its value is never read.`
  - `src/game/ai/bot.ts(98,11): error TS6133: 'reserve' is declared but its value is never read.`
  - `src/game/boot.ts(16,172): error TS6133: 'addWallCollider' is declared but its value is never read.`
  - `src/game/boot.ts(93,11): error TS6133: 'inputSendTimer' is declared but its value is never read.`
  - `src/game/boot.ts(119,11): error TS6133: 'uiTimer' is declared but its value is never read.`

---

## 3. Existing Vitest Suite (`npm test`)

- **Command:** `node ./node_modules/vitest/vitest.mjs run`
- **Exit Code:** `0`
- **Actual Output:**
  ```text
   RUN  v3.2.7 C:/Users/ITC/Desktop/CR-UNLEVEL

   ✓ src/game/systems/systems.test.ts (26 tests) 8ms
   ✓ src/game/net/multiplayer2.test.ts (2 tests) 6126ms
     ✓ weapon switching: invalid id is ignored, valid switches broadcast to both clients 1989ms
     ✓ combat: authoritative sniper hit kills the target, who then respawns; aiming away misses 3432ms
   ✓ src/game/net/multiplayer.test.ts (6 tests) 8370ms
     ✓ a client in another room does not receive private room events 1520ms
     ✓ disconnecting a client removes or marks that player correctly 6005ms

   Test Files  3 passed (3)
        Tests  34 passed (34)
     Duration  9.07s
  ```
  *(Note the `6005ms` duration on the disconnect test — confirming `BUG-030` where the 6,000 ms timeout expires before `a.disconnect()` runs!)*

---

## 4. Production Client Build (`npm run build`)

- **Command:** `npm.cmd run build` (`tsc -b && vite build`)
- **Exit Code:** `0`
- **Actual Output:**
  ```text
  vite v7.3.7 building client environment for production...
  ✓ 90 modules transformed.
  dist/index.html                     0.62 kB │ gzip:     0.40 kB
  dist/assets/index-B9ckGHxI.css     12.21 kB │ gzip:     3.60 kB
  dist/assets/index-D9kif4SB.js   3,365.22 kB │ gzip: 1,159.58 kB

  (!) Some chunks are larger than 500 kB after minification.
  GAME BUILD: verified 3 output files in C:\Users\ITC\Desktop\CR-UNLEVEL\dist
  ✓ built in 3.61s
  ```

---

## 5. Smoke Verification Script (`scripts/verify-game.mjs` — `BUG-021`, `BUG-002`)

1. **Default execution (`node scripts/verify-game.mjs`):**
   - **Exit Code:** `1`
   - **Actual Output:** `VERIFY FAIL: no usable browser found (playwright bundled/chrome/chromium all unavailable)`
2. **With system Chrome (`$env:CHROMIUM_PATH="C:\Program Files\Google\Chrome\Application\chrome.exe"; node scripts/verify-game.mjs`):**
   - **Exit Code:** `1`
   - **Actual Output:**
     ```text
     VERIFY FAIL: 1 console error(s): Failed to load resource: the server responded with a status of 404 (Not Found)
     ```
   - **Generated Screenshots Inspected (`verification-shots/01-title.png`, `02-gameplay.png`, `03-paused.png`):**
     - `01-title.png`: Title screen renders desert arena normally.
     - `02-gameplay.png`: **Player has fallen underneath the map into grey void**, looking up at the bottom cones of distant sand dunes, holding an oversized 1.0m block fallback pistol, with `#mute-btn` overlapping `.ammo-panel` (`SP-9`) and timer frozen at `01:15`.
     - `03-paused.png`: Pause modal displayed over the void view.

---

## 6. Existing Playwright E2E Suite (`npx playwright test` — `BUG-020`)

- **Command:** `node ./node_modules/@playwright/test/cli.js test --reporter=list`
- **Exit Code:** `1`
- **Actual Output:**
  ```text
  Error: Process from config.webServer was not able to start. Exit code: 1
  ```
  *(Caused by `bash -c 'PORT=31339 npx tsx server/index.ts'` in `playwright.config.ts:17`. Tracked `test-results/` files that Playwright cleared on startup were immediately restored via `git checkout -- test-results`.)*

---

## 7. Dependency Vulnerability Scan (`npm audit` — `BUG-018`)

- **Command:** `npm.cmd audit --json`
- **Exit Code:** `1`
- **Actual Summary:**
  ```json
  "vulnerabilities": {
    "info": 0,
    "low": 0,
    "moderate": 1,
    "high": 5,
    "critical": 2,
    "total": 8
  }
  ```
  - Production server findings: `engine.io` (`GHSA-v775-f652-7rv6`, High 7.5), `ws` (`GHSA-37g9-w4hg-h9qr`, High 7.5), plus transitive `socket.io-adapter`, `engine.io-client`, `socket.io-client`.
  - Dev findings: `tinypool` (Critical × 2), `vitest` / `@vitest/mocker` (Critical / Moderate).

---

## 8. Isolated Audit Reproduction Suites (`docs/audit/repro/`)

### 8.1 Vitest Server, Security, Bot AI & Logic Repro (`19/19` Confirmed)
- **Command:** `node ./node_modules/vitest/vitest.mjs run --config docs/audit/repro/vitest.audit.config.ts`
- **Exit Code:** `0` (**19 passed / 19**, confirming all 19 buggy behaviors!)
- **Confirmed Reproductions:**
  - `SEC-CRASH-1`: `null` message threw `TypeError: Cannot read properties of null (reading 'type')` (`BUG-001`).
  - `BUG-NET-CLIENT-1`: `nc.myPlayerId === null` & `nc.isInRoom === false` after `room_created` (`BUG-010`).
  - `SEC-INFO-1`: Unjoined spy socket received private `roomCode` via `room_list` (`BUG-017`).
  - `SEC-VALID-1`: `maxPlayers: 0` locked room & `set_team: "spectator"` bypassed team balance (`BUG-017`).
  - `BUG-MP-GAMEPLAY`: Diagonal `W+D` rejected (`BUG-015`), free unowned weapon switch (`BUG-008`), shooting through walls during `"buy"` healed injured victim from `66 HP` up to `74 HP` (`BUG-005`, `BUG-016`), `purchase: "toString"` poisoned credits to `NaN`/`null` enabling free `$2,400` sniper purchase (`BUG-008`), missing `moveX` poisoned position to `NaN`/`null` granting sniper invincibility (`BUG-009`), and empty `in_progress` room persisted at `playerCount: 0` (`BUG-007`).
  - `SEC-CORS-1`: `Access-Control-Allow-Credentials: true` returned with wildcard CORS (`BUG-017`).
  - `BUG-BOT-1..3`: Bot detected and fired at player through solid 2.8m wall (`x = -8`), and Round-2 bot `100` took `0` damage (`damageBot === false`, `hp === 100`) due to dead Round-1 bot `100` (`BUG-014`).
  - `logic.repro.ts` (`12/12`): Confirmed 75s freeze (`BUG-012`), Round 1 → 3 skip (`BUG-012`), `winScore === 3` (`BUG-012`), 12× pistol non-kill (`BUG-005`), 220 pistol headshot double-multiplier (`BUG-016`), client/server opposite movement signs (`BUG-015`), impossible level-ground headshot (`BUG-016`), and unowned `$1,500` rifle vs `$800` start credits (`BUG-013`).
- *(Note: Attempting to import `@dimforge/rapier3d-compat` in Vitest Node threw `ReferenceError: exports is not defined in ES module scope` / `TypeError: Cannot assign to read only property 'init'`, confirming `BUG-027`.)*

### 8.2 Headless Browser Physics, Collision & Economy Probe (`browser-physics-and-ui.mjs`)
- **Command:** `node docs/audit/repro/browser-physics-and-ui.mjs`
- **Exit Code:** `0`
- **Verbatim Telemetry Output:**
  ```json
  {
    "missingPistol404": true,
    "freeFallYAfter500ms": 1.34770667552948,
    "initialModeOverrodeBuy": true,
    "midAirJetpack": {
      "yBeforeJump": -1.8055427074432373,
      "yAfterJump": 0.5231847167015076,
      "climbedInMidAir": true
    },
    "walkedOutOfMapBounds": {
      "z": 20.32506561279297,
      "passedPerimeterWallAt17": true
    },
    "fallsWhilePaused": {
      "mode": "paused",
      "y1": -15.73695182800293,
      "y2": -15.73695182800293,
      "fellDuringPause": false
    },
    "eliminatingAllBotsInRound1DoesNotEndRound": {
      "enemies": 0,
      "credits": 1400,
      "mode": "playing",
      "bannerActive": false
    },
    "round2SkippedAndEconomy": {
      "mode": "buy",
      "round": 3,
      "credits": 1400,
      "rifleBadge": "مملوك",
      "rifleDisabled": false
    },
    "armorWipedAndPurchaseRefunded": {
      "armorAfterBuy": 50,
      "creditsAfterBuy": 750,
      "armorAfterStartingRound": 0,
      "expectedCreditsAfter7Kills": 1800,
      "actualCreditsAfter7Kills": 2450,
      "refundedSpentCredits": 650
    },
    "subpathWasm404": false
  }
  ```
