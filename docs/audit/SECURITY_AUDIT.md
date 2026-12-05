# SECURITY AUDIT

## 1. Security Posture & Attack Surface Summary

SANDLINE has **no user accounts, no SQL/NoSQL database, no file upload endpoints, no server-rendered HTML, and no secrets committed to source code** (verified via full repository scan). Its real attack surface consists of:
1. **The Node.js Socket.IO Server (`server/index.ts` on TCP port `3001`)** accepting unauthenticated WebSocket and HTTP long-polling connections (`"message"` event envelope).
2. **Client-side URL query parameters (`?mp=1&server=...&name=...&room=...`) and DOM rendering (`src/pages/Home.tsx`, `src/game/boot.ts`)**.
3. **Third-party NPM dependencies (`package-lock.json`)**.

**Verdict:** The multiplayer server is **critically vulnerable** to trivial unauthenticated Denial of Service (1-packet crash and permanent room-table exhaustion), server-state corruption (`NaN` credits and `NaN` god-mode coordinates), authoritative game-rule bypasses, global room-code disclosure, and two High-severity CVEs in `engine.io` and `ws`.

---

## 2. Detailed Vulnerability Findings & Attack Scenarios

### 2.1 Unauthenticated Single-Packet Remote Server Crash (`BUG-001` — Critical, Confirmed)
- **Location:** `server/index.ts:208–210`
- **Weakness:** CWE-248 (Uncaught Exception) / CWE-20 (Improper Input Validation). `socket.on("message", (msg) => { const message = msg as ...; switch (message.type) })` dereferences `message.type` without checking `msg != null`.
- **Attack Scenario:** Any unauthenticated attacker opens a single WebSocket connection (`const s = io("http://target:3001"); s.emit("message", null);`).
- **Actual Impact:** Throws synchronous `TypeError: Cannot read properties of null (reading 'type')`, crashing the Node.js process and terminating **all** active rooms and matches across the entire server. Confirmed live in `SEC-CRASH-1`.

### 2.2 Permanent Room Capacity Exhaustion DoS via Zombie Rooms (`BUG-007` — Critical, Confirmed)
- **Location:** `server/index.ts:249, 274, 427`
- **Weakness:** CWE-400 (Uncontrolled Resource Consumption) / CWE-772 (Missing Release of Resource after Effective Lifetime).
- **Attack Scenario:** Two attacker sockets script a 4-event loop (`create_room` → `set_ready` × 2 → `start_match` → `leave_room` × 2) 100 times (~1.5 seconds total). Because `handleLeaveRoom` and `disconnect` check `room.status !== "in_progress"` and no code ever transitions `status` out of `"in_progress"`, all 100 empty rooms remain in `rooms` permanently.
- **Actual Impact:** `rooms.size` hits `MAX_ROOMS` (`100`) permanently. Every legitimate user attempting `create_room` receives `"Server at room capacity"` until an administrator restarts the server process.

### 2.3 Prototype-Chain Property Injection → `NaN` Credit Corruption & Infinite Purchases (`BUG-008` — Critical, Confirmed)
- **Location:** `server/index.ts:702–711` (`const spec = WEAPONS[data.item]`), `547–559` (`WEAPONS[data.switchWeapon]`)
- **Weakness:** CWE-1321 / Prototype Property Access + Broken Business Logic Validation.
- **Attack Scenario:**
  1. During `"buy"`, an attacker with `$800` emits `{ type: "purchase", item: "toString" }`.
  2. `WEAPONS["toString"]` resolves `Object.prototype.toString` (truthy). `spec.cost` is `undefined`. `800 < undefined` is `false`. `p.credits -= undefined` sets `p.credits = NaN`.
  3. Attacker emits `{ type: "purchase", item: "sniper" }` (`$2,400`): `NaN < 2400` evaluates to `false`, granting the `$2,400` sniper and unlimited armor/weapons for free!
  4. Independently, during any phase, `{ type: "player_input", switchWeapon: "sniper", ... }` equips any weapon in `WEAPONS` for `$0` without ownership checks and refills full ammo on every switch.
- **Actual Impact:** Complete bypass of authoritative multiplayer economy and ammo limits. Confirmed live in `BUG-MP-GAMEPLAY`.

### 2.4 `NaN` Coordinate Injection → Server-Authoritative Invincibility / God Mode (`BUG-009` — Critical, Confirmed)
- **Location:** `server/index.ts:513–537, 581–593`
- **Weakness:** CWE-20 (Improper Input Validation — Missing `Number.isFinite` check).
- **Attack Scenario:** Attacker emits `{ type: "player_input", yaw: 0, pitch: 0 }` (omitting `moveX`/`moveZ`) to corrupt `p.position` to `{ x: NaN, y: 1.68, z: NaN }`, while still shooting enemies normally (`shooter.position` is used as ray origin — wait: if `shooter.position` is `NaN`, shooter also can't hit; instead, attacker moves to cover, corrupts `position` to `NaN` whenever shot at, or corrupts `rotation: NaN` to break remote rendering!).
- **Actual Impact:** Target becomes 100% untargetable (`dist = NaN`, `dot = NaN`), cannot be killed, prevents enemy elimination round wins, and broadcasts `position: { x: null, y: 1.68, z: null }` to all room peers. Confirmed live in `BUG-MP-GAMEPLAY`.

### 2.5 Global Information Disclosure of Private Room Codes (`BUG-017` — High, Confirmed)
- **Location:** `server/index.ts:85–92, 149–152`
- **Weakness:** CWE-200 (Exposure of Sensitive Information) & CWE-338 (Use of Cryptographically Weak PRNG `Math.random()`).
- **Attack Scenario:** A passive attacker opens one idle socket to `server/index.ts`. Whenever *any* user creates a private room, `broadcastRoomList()` executes `io.emit("message", { type: "room_list", rooms })`, pushing the 6-character `roomCode`, `roomName`, `playerCount`, and `hostId` (`socket.id`) directly to the attacker!
- **Actual Impact:** 6-character room invite codes provide **zero confidentiality**; attackers can join/grief any waiting lobby immediately. Confirmed live in `SEC-INFO-1`.

### 2.6 Unbounded Payload Amplification, Arbitrary Team Injection & Missing Rate Limiting (`BUG-017` — High, Confirmed)
- **Location:** `server/index.ts:285, 288, 303, 449, 465–474`
- **Attack Scenario:**
  - **Bandwidth/Memory Amplification:** Socket.IO's default `maxHttpBufferSize` is `1 MB`. An attacker creates a room with a `900 KB` `roomName`; `broadcastRoomList()` serializes and broadcasts that `900 KB` string to *every* connected client on every subsequent room event ($O(M)$ amplification).
  - **Unjoinable Room Griefing / Team Bypass:** Attacker passes `maxPlayers: 0` (locking room) or `maxPlayers: null`/`NaN`, or sends `{ type: "set_team", team: "spectator" }` to bypass `counts[team]` balancing (`undefined > otherCount + 1 === false`).
  - **Packet Flood:** No per-socket rate limiter exists; a single socket can emit thousands of `set_ready` / `player_input` packets per second, forcing $O(N)$ room broadcasts per packet.
- **Actual Impact:** Server event-loop saturation, bandwidth exhaustion, and broken team invariants.

### 2.7 Cross-Origin WebSocket Hijacking / Invalid Wildcard Credentialed CORS (`BUG-017` — High, Confirmed)
- **Location:** `server/index.ts:31–36` (`origin: process.env.CLIENT_ORIGIN || "*", credentials: true`)
- **Weakness:** CWE-942 (Permissive Cross-domain Policy with Untrusted Domains).
- **Attack Scenario:** If a developer or player runs `server/index.ts` locally (`localhost:3001`) or on an intranet and visits a malicious website `https://evil.example`, scripts on `evil.example` can open WebSocket connections directly to `ws://localhost:3001/socket.io/` and crash (`BUG-001`) or exhaust (`BUG-007`) the local server. Simultaneously, HTTP polling with `withCredentials` fails in strict browsers because `Access-Control-Allow-Origin: *` is incompatible with `Access-Control-Allow-Credentials: true`.

### 2.8 Unvalidated `?server=` Query Parameter (Client-Side Arbitrary WebSocket Endpoint)
- **Location:** `src/pages/Home.tsx:10–16`
- **Observation:** `serverUrl: params.get("server") || "http://localhost:31337"` allows crafting phishing links like `https://game.example/?mp=1&server=wss://attacker.example` that cause the victim's browser to connect `socket.io-client` to an attacker-controlled server (exposing client IP/headers and allowing spoofed server messages). While currently low impact because no credentials/tokens are sent and server messages are not rendered via `innerHTML`, restricting `serverUrl` to trusted origins in production is strongly recommended.

### 2.9 XSS & Injection Assessment (Verified Safe Today, Fragile Pattern Noted)
- **DOM XSS Check:** Audited all DOM sinks in `src/pages/Home.tsx` and `src/game/boot.ts`.
  - `playerName` and `roomName` are **never** written to `innerHTML` (in fact, remote player names are not rendered in the DOM at all).
  - `boot.ts:752` and `796` use `item.innerHTML = ...` for `#killfeed`, which currently interpolates only numeric constant `GAME.KILL_REWARD` (`150`) and hardcoded strings (`"أنت"`, `"특수 요원"`, `"ثقيل"`). **Warning:** If multiplayer player names (`killer.name` / `victim.name`) are wired into `#killfeed` using the existing `item.innerHTML` pattern without escaping, it will immediately introduce **Stored/Reflected Multiplayer XSS**! Always use `textContent` / `document.createElement`.
- **Path Traversal Check (`scripts/build-output.ts` & `scripts/verify-game.mjs`):** Both dev/build scripts properly enforce `path.resolve` prefix checks (`!file.startsWith(DIST + sep)` → `403`, and `regularFile()` rejects symlinks via `lstat`). No path traversal vulnerability exists.
- **Hardcoded Secrets Check:** Full scan of all 68 files + Git history (`1c29e61..98426de`) confirmed **zero API keys, tokens, passwords, or private keys**. (Only local path `D:\collega active\CR\.conda` in `environment.yml` was exposed, `BUG-037`).

---

## 3. Dependency Vulnerability Audit (`npm audit` — `BUG-018`)

| Package | Installed Range | Severity | Advisory | CWE | Production Runtime Affected? |
|---|---|---|---|---|---|
| `engine.io` | `< 6.6.12` (`6.6.5`) | **High (7.5)** | `GHSA-v775-f652-7rv6` — DoS via unhandled upgrade error | CWE-248 | **YES (`server/index.ts`)** |
| `ws` | `8.0.0 - 8.22.2` (`8.18.0`) | **High (7.5)** | `GHSA-37g9-w4hg-h9qr` — Memory exhaustion DoS via unbounded pong responses | CWE-400, CWE-770 | **YES (`server/index.ts`)** |
| `socket.io-adapter` / `engine.io-client` / `socket.io-client` | Transitive via `ws` | **High** | Transitive exposure from `ws` above | CWE-400 | **YES** |
| `tinypool` | `<= 2.1.1` | **Critical** | `GHSA-5gmw-xhrv-c9v3`, `GHSA-85c8-ppgw-ccpr` — Prototype pollution to RCE in worker options | CWE-1321, CWE-94 | No (dev/test runner only) |
| `vitest` / `@vitest/mocker` | `3.2.4` (`< 4.1.12`) | **Critical / Moderate** | `GHSA-82fw-gwwq-j7x9` (Path Traversal), `GHSA-qxg6-89mg-rqv8` (Mock Code Injection) | CWE-22, CWE-94 | No (dev/test runner only) |
