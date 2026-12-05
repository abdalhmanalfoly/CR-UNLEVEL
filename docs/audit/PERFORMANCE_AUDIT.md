# PERFORMANCE AND SCALABILITY AUDIT

Findings below explicitly separate **measured runtime/build metrics** from **architectural scaling bottlenecks** derived from algorithmic analysis.

---

## 1. Measured Build, Asset & Runtime Metrics

| Metric | Measured Value | Source / Evidence | Assessment |
|---|---|---|---|
| Main client JS bundle (`dist/assets/index-D9kif4SB.js`) | **3,365.22 kB** minified (`1,159.58 kB` gzip) | `npm run build` output | **Poor (`BUG-029`)** — 6.7× Vite's 500 kB chunk budget; single blocking script |
| Duplicate unused WASM (`dist/rapier_wasm3d_bg.wasm`) | **1,698.09 kB** | `public/rapier_wasm3d_bg.wasm` + `browser-physics-and-ui.mjs` | **100% wasted (`BUG-029`)** — `@dimforge/rapier3d-compat` embeds base64 WASM in JS and never fetches this file |
| Shipped 3D weapon GLBs (`rifle` + `sniper`) | **3,108.7 kB + 1,690.4 kB = 4,799.1 kB** | `public/assets/weapons/*/model.glb` | Heavy for 2 low-texture vertex-colored weapons (no Draco/Meshopt compression applied to final GLBs despite `@gltf-transform` + `meshoptimizer` in `devDependencies`) |
| CSS bundle (`dist/assets/index-B9ckGHxI.css`) | **12.21 kB** (`3.60 kB` gzip) | `npm run build` output | Healthy |
| Total `dist/` static payload | **9.87 MB** | `dist/` directory | Excessive for a single procedural arena |

---

## 2. Network & Server Scalability Bottlenecks

### 2.1 $O(N^2 \times 60\text{ Hz})$ Per-Frame Broadcast Storm (`BUG-028` — Confirmed)
- **Code:** `src/game/boot.ts:93` (`inputSendTimer` unused), `boot.ts:922–934`, `server/index.ts:533–537`.
- **Mechanism:** Every connected client calls `networkClient.sendPlayerInput(...)` inside the 60 Hz fixed-timestep loop — even when standing completely still with zero mouse movement. For each received `player_input`, `server/index.ts` immediately executes `broadcastToRoom(room.roomCode, { type: "player_updated", ... })`, serializing and sending a packet to all $N$ players in the room (including the sender).
- **Throughput Math:**
  - **2 players:** $2 \times 60 = 120$ inbound/s, $2 \times 2 \times 60 = 240$ outbound/s.
  - **10 players (`maxPlayers` default):** $10 \times 60 = 600$ inbound/s, $10 \times 10 \times 60 = \mathbf{6,000}$ outbound JSON frames/s per room.
  - **100 rooms (`MAX_ROOMS`):** **$60,000$ inbound/s and $600,000$ outbound Socket.IO frames/s** on a single Node.js thread — guaranteed event-loop saturation and latency collapse well before server capacity.
- **Remediation:** Throttle client `player_input` to 20–30 Hz via `inputSendTimer`, skip redundant idle frames, and broadcast a single coalesced world-state snapshot per room on the 30 Hz server tick ($10 \times 30 = 300$ outbound/s per 10-player room — a **20× reduction**).

### 2.2 Global `io.emit("room_list")` Amplification (`BUG-017` — Confirmed)
- **Code:** `server/index.ts:149–152` (`broadcastRoomList()`).
- **Mechanism:** Every `create_room`, `join_room`, and `leave_room` serializes the entire `rooms` map (`Array.from(rooms.values()).map(createRoomInfo)`) and broadcasts it via `io.emit` to **every connected socket** (even players mid-firefight who have no lobby UI!). With $C$ total clients and $R$ rooms, each lobby action costs $O(C \times R)$ serialization/network work, compounded by unvalidated `roomName` string lengths.

### 2.3 Immortal Zombie Rooms in 30 Hz Server Tick (`BUG-007` — Confirmed)
- **Code:** `server/index.ts:729–790`.
- **Mechanism:** Because `in_progress` rooms are never deleted when empty (`BUG-007`), every historical match remains in `rooms` and is iterated 30 times per second forever (scanning `room.players.values()` for respawns and decrementing `roundTimer`).

---

## 3. Client Rendering, Memory & CPU Hot-Path Issues

### 3.1 Per-Frame Heap Allocations in `BotController` (`BUG-032` — High Confidence)
- **Code:** `src/game/ai/bot.ts:215–220, 299–306, 353` and `src/game/boot.ts:737`.
- **Mechanism:** With 7 bots in Round 3 (or 11–17 bots stacked across rounds due to `BUG-014`!), `perceive()` allocates 3 `new THREE.Vector3` instances per bot per 60 Hz frame (`1,260+` objects/s), plus `position.clone()` in `lookAt()` every frame while aiming/engaging (`+420` objects/s). Over a 75-second round, this churns **> 125,000 short-lived `Vector3` allocations** in the hot loop.

### 3.2 Redundant Per-Frame DOM Writes & Double Camera Projection (`BUG-032`)
- **Code:** `src/game/boot.ts:946–947, 979, 998–1020`.
- **Mechanism:**
  - `updateCamera(dt)` (including `this.camera.updateProjectionMatrix()`) executes in **both** `update(dt)` (`line 946`) and `render()` (`line 979`).
  - `updateUI()` (`lines 998–1020`) executes unconditionally every 60 Hz tick (`line 947`), invoking `toLocaleString("en-US")`, template formatting, `document.getElementById(...)` × 14, `.textContent = ...` × 12, and `.style.setProperty("--gap", ...)` even when values have not changed (`uiTimer` at `boot.ts:119` was declared to throttle HUD updates and left unused!).

### 3.3 Scene Graph & GPU Resource Leaks (`BUG-014`, `BUG-031`, `BUG-035`)
1. **Un-disposed Round Bots (`BUG-014`):** `spawnBotsForRound()` never removes prior rounds' bots; each new round adds 4–7 new `THREE.Group`s, `CapsuleGeometry`s, `SphereGeometry`s, and `MeshStandardMaterial`s to `this.scene` and `this.shootableTargets` (increasing raycast intersection cost on every shot!).
2. **Remote Player Churn Leak (`BUG-031`):** `spawnRemotePlayer` creates unshared geometries/materials per join, and `onPlayerLeft` calls `scene.remove(rp.mesh)` without `.dispose()`.
3. **Rapier WASM Heap Leak (`BUG-003`):** `disposePhysics()` (`collision.ts:159–163`) sets `world = null` without calling `world.free()`, leaking Rust/WASM linear-memory allocations across `stopGame()`/`startGame()` cycles.
4. **Dead `EnemyManager` Pool (`BUG-035`):** Allocates 42 unused shadow-casting meshes in `this.scene` (`visible = false`) on startup.
5. **`preserveDrawingBuffer: true` (`boot.ts:138`):** Enabled permanently in production solely so `scripts/verify-game.mjs` can call `gl.readPixels()`, preventing driver double-buffer optimizations and increasing GPU bandwidth on tile-based/integrated GPUs.
