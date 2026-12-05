/**
 * AUDIT REPRO — Active server, security, physics, bot, and client-network bug verification.
 * Every test asserts the ACTUAL defective behavior so a passing test = confirmed reproduction.
 * Does NOT modify any application source files.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { io, type Socket } from "socket.io-client";
import * as THREE from "three";
import { World } from "../../../src/game/world";
import { BotManager } from "../../../src/game/ai/bot";
import { NetworkClient } from "../../../src/game/net/client";
import { WEAPONS } from "../../../src/game/config";

const PORT = 31441;

class AuditSocket {
  socket: Socket;
  queue: any[] = [];
  handlers: Array<(m: any) => void> = [];
  constructor(url: string) {
    this.socket = io(url, { transports: ["websocket"] });
    this.socket.on("message", (m: any) => {
      this.queue.push(m);
      for (const h of [...this.handlers]) h(m);
    });
  }
  waitConnect(): Promise<void> {
    if (this.socket.connected) return Promise.resolve();
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("connect timeout")), 5000);
      this.socket.once("connect", () => { clearTimeout(t); res(); });
      this.socket.once("connect_error", (e) => { clearTimeout(t); rej(e); });
    });
  }
  waitFor(type: string, ms = 3000): Promise<any> {
    const idx = this.queue.findIndex((m) => m && m.type === type);
    if (idx >= 0) return Promise.resolve(this.queue.splice(idx, 1)[0]);
    return new Promise((res, rej) => {
      const t = setTimeout(() => {
        this.handlers = this.handlers.filter((x) => x !== h);
        rej(new Error(`timeout waiting for ${type}`));
      }, ms);
      const h = (m: any) => {
        if (m && m.type === type) {
          clearTimeout(t);
          this.handlers = this.handlers.filter((x) => x !== h);
          const i = this.queue.indexOf(m);
          if (i >= 0) this.queue.splice(i, 1);
          res(m);
        }
      };
      this.handlers.push(h);
    });
  }
  emit(msg: any): void { this.socket.emit("message", msg); }
  close(): void { try { this.socket.disconnect(); } catch {} }
}

describe("Active Server & Security Bug Reproductions", () => {
  let srv: any;

  beforeAll(async () => {
    process.env.PORT = String(PORT);
    srv = await import("../../../server/index.ts");
    await new Promise((r) => setTimeout(r, 200));
  });

  afterAll(async () => {
    try { srv.io.close(); } catch {}
    try { srv.httpServer.close(); } catch {}
  });

  it("SEC-CRASH-1: sending null message payload throws synchronous TypeError in server message listener", async () => {
    const c = new AuditSocket(`http://localhost:${PORT}`);
    await c.waitConnect();
    // Intercept uncaughtException in this process so we prove the exact TypeError without killing vitest
    const caught = new Promise<Error>((resolve) => {
      const onUncaught = (err: Error) => {
        process.off("uncaughtException", onUncaught);
        resolve(err);
      };
      process.on("uncaughtException", onUncaught);
    });
    c.emit(null);
    const err = await caught;
    expect(err).toBeInstanceOf(TypeError);
    expect(err.message).toMatch(/Cannot read properties of null/);
    c.close();
  });

  it("BUG-NET-CLIENT-1: NetworkClient forgets to store playerId and roomCode on room_created", async () => {
    const nc = new NetworkClient();
    const created = new Promise<string>((resolve) => {
      nc.onConnect = () => nc.createRoom("HostTest", "Host");
      nc.onRoomCreated = (code) => resolve(code);
    });
    nc.connect(`http://localhost:${PORT}`);
    const code = await created;
    expect(code).toHaveLength(6);
    // Host is in the room on the server, yet NetworkClient reports null/false!
    expect(nc.myPlayerId).toBeNull();
    expect(nc.isInRoom).toBe(false);
    nc.leaveRoom();
    await new Promise((r) => setTimeout(r, 50));
    nc.disconnect();
  });

  it("SEC-INFO-1: broadcastRoomList leaks every roomCode globally to unjoined sockets", async () => {
    const spy = new AuditSocket(`http://localhost:${PORT}`);
    const host = new AuditSocket(`http://localhost:${PORT}`);
    await Promise.all([spy.waitConnect(), host.waitConnect()]);
    spy.queue = [];
    host.emit({ type: "create_room", roomName: "SecretLobby", playerName: "Alice" });
    const created = await host.waitFor("room_created");
    const leaked = await spy.waitFor("room_list");
    const codes = leaked.rooms.map((r: any) => r.roomCode);
    expect(codes).toContain(created.roomCode);
    host.emit({ type: "leave_room" });
    host.close();
    spy.close();
  });

  it("SEC-VALID-1: set_team accepts arbitrary invalid team strings and maxPlayers accepts 0/NaN", async () => {
    const a = new AuditSocket(`http://localhost:${PORT}`);
    await a.waitConnect();
    a.emit({ type: "create_room", roomName: "ZeroCap", playerName: "A", maxPlayers: 0 });
    const created = await a.waitFor("room_created");

    // Nobody can join because players.size (1) >= maxPlayers (0)
    const b = new AuditSocket(`http://localhost:${PORT}`);
    await b.waitConnect();
    b.emit({ type: "join_room", roomCode: created.roomCode, playerName: "B" });
    const joinErr = await b.waitFor("error");
    expect(joinErr.message).toBe("Room is full");

    // Arbitrary team bypasses balance check because counts['spectator'] is undefined
    a.queue = [];
    a.emit({ type: "set_team", team: "spectator" });
    const list = await a.waitFor("player_list");
    expect(list.players[0].team).toBe("spectator");

    a.emit({ type: "leave_room" });
    a.close();
    b.close();
  });

  it("BUG-MP-GAMEPLAY: diagonal movement rejected, NaN position grants god-mode, free weapon/ammo cheat, damage heals injured victim, buy-phase shooting, and immortal zombie room", async () => {
    const a = new AuditSocket(`http://localhost:${PORT}`);
    const b = new AuditSocket(`http://localhost:${PORT}`);
    await Promise.all([a.waitConnect(), b.waitConnect()]);

    a.emit({ type: "create_room", roomName: "CombatAudit", playerName: "A" });
    const { roomCode } = await a.waitFor("room_created");
    b.emit({ type: "join_room", roomCode, playerName: "B" });
    await b.waitFor("room_joined");
    a.emit({ type: "set_ready", ready: true });
    b.emit({ type: "set_ready", ready: true });
    await new Promise((r) => setTimeout(r, 80));
    a.queue = [];
    b.queue = [];

    a.emit({ type: "start_match" });
    const startA = await a.waitFor("match_start");
    expect(startA.roundState).toBe("buy");

    // 1) Diagonal W+D (moveX=1, moveZ=1) is rejected with "Invalid movement"
    a.emit({ type: "player_input", moveX: 1, moveZ: 1, yaw: 0, pitch: 0, fire: false, aim: false, reload: false, jump: false, timestamp: Date.now() });
    const diagErr = await a.waitFor("error");
    expect(diagErr.message).toBe("Invalid movement");

    // 2) Free weapon switch to rifle ($1500) during BUY phase with only $800 credits, without purchasing
    a.emit({ type: "player_input", moveX: 0, moveZ: 0, yaw: 0, pitch: 0, fire: false, aim: false, reload: false, switchWeapon: "rifle", jump: false, timestamp: Date.now() });
    const sw = await a.waitFor("weapon_switched");
    expect(sw.weapon).toBe("rifle");

    // 3) Firing through walls during BUY phase & server damage healing bug:
    // A at (-17, -13) shoots B at (16, -12) across the entire map through obstacles during "buy" phase!
    // Rifle body shot = 34 dmg -> B health becomes 66.
    // Switch A to shotgun (18 dmg) and shoot B again -> B health HEALS from 66 UP TO 82!
    a.emit({ type: "player_input", moveX: 0, moveZ: 0, yaw: -Math.PI / 2, pitch: 0, fire: true, aim: false, reload: false, jump: false, timestamp: Date.now() });
    const hit1 = await a.waitFor("shoot_validated");
    expect(hit1.hit).toBe(true);
    expect(hit1.damage).toBe(34);

    await new Promise((r) => setTimeout(r, 150));
    a.emit({ type: "player_input", moveX: 0, moveZ: 0, yaw: -Math.PI / 2, pitch: 0, fire: false, aim: false, reload: false, switchWeapon: "smg", jump: false, timestamp: Date.now() });
    await a.waitFor("weapon_switched");
    await new Promise((r) => setTimeout(r, 150));
    a.emit({ type: "player_input", moveX: 0, moveZ: 0, yaw: -Math.PI / 2, pitch: 0, fire: true, aim: false, reload: false, jump: false, timestamp: Date.now() });
    const hitSmg = await a.waitFor("shoot_validated");
    expect(hitSmg.hit).toBe(true);
    expect(hitSmg.damage).toBe(26);

    // Ask server for player_list by toggling ready so we can inspect B's authoritative server health!
    a.emit({ type: "set_ready", ready: true });
    const plist = await a.waitFor("player_list");
    const bState = plist.players.find((p: any) => p.id === b.socket.id);
    // B took 34 + 26 = 60 total damage (should be 40 HP), yet B's health HEALED from 66 UP TO 74 (100 - 26)!
    expect(bState.health).toBe(74);

    // 4) Prototype-property purchase ("toString") corrupts server credits to NaN (JSON-serialized as null),
    //    bypassing `p.credits < spec.cost` (NaN < 2400 === false) and granting INFINITE FREE PURCHASES!
    a.emit({ type: "purchase", item: "toString" });
    const nanScore = await a.waitFor("score_update");
    expect(nanScore.credits).toBeNull(); // JSON.stringify(NaN) === "null"
    await a.waitFor("weapon_switched");
    // Now buy $2,400 sniper with corrupted NaN credits (started with only $800!) -> SUCCEEDS!
    a.emit({ type: "purchase", item: "sniper" });
    const freeSniper = await a.waitFor("weapon_switched");
    expect(freeSniper.weapon).toBe("sniper");
    await a.waitFor("score_update");

    // 5) Omitting moveX (undefined -> Math.abs(undefined) === NaN) corrupts B's server position to NaN
    //    (serialized as null over JSON) -> B becomes untargetable (god mode) against A's sniper!
    a.queue = [];
    b.emit({ type: "player_input", yaw: 0, pitch: 0, fire: false, aim: false, reload: false, jump: false, timestamp: Date.now() });
    const nanUpd = await a.waitFor("player_updated");
    expect(nanUpd.updates.position.x).toBeNull();

    await new Promise((r) => setTimeout(r, 1100));
    a.emit({ type: "player_input", moveX: 0, moveZ: 0, yaw: -Math.PI / 2, pitch: 0, fire: true, aim: false, reload: false, jump: false, timestamp: Date.now() });
    const missNan = await a.waitFor("shoot_validated");
    expect(missNan.hit).toBe(false);

    // 6) Both players leave the in_progress match -> room is NEVER deleted (immortal zombie room)!
    const spy = new AuditSocket(`http://localhost:${PORT}`);
    await spy.waitConnect();
    spy.queue = [];
    a.emit({ type: "leave_room" });
    await spy.waitFor("room_list"); // after A leaves (playerCount = 1)
    b.emit({ type: "leave_room" });
    const afterLeave = await spy.waitFor("room_list"); // after B leaves (playerCount = 0)
    const zombie = afterLeave.rooms.find((r: any) => r.roomCode === roomCode);
    expect(zombie).toBeDefined();
    expect(zombie.playerCount).toBe(0);
    expect(zombie.status).toBe("in_progress");

    a.close();
    b.close();
    spy.close();
  });

  it("SEC-CORS-1: wildcard Access-Control-Allow-Origin combined with Access-Control-Allow-Credentials: true", async () => {
    const res = await fetch(`http://localhost:${PORT}/socket.io/?EIO=4&transport=polling`, {
      headers: { Origin: "https://evil.example" },
    });
    const acao = res.headers.get("access-control-allow-origin");
    const acac = res.headers.get("access-control-allow-credentials");
    // Either '*' + 'true' (invalid CORS combo) or reflected arbitrary origin + 'true' (CSWSH / credentialed cross-origin)
    expect(acac).toBe("true");
    expect(acao === "*" || acao === "https://evil.example").toBe(true);
  });
});

describe("Active Bot AI Bug Reproductions", () => {

  it("BUG-BOT-1..3: bots detect player through solid walls, reload in 1 frame with infinite ammo, and duplicate IDs make Round-2 bots invincible", () => {
    // Minimal canvas mock for World's procedural sand texture in Node
    const origDoc = (globalThis as any).document;
    (globalThis as any).document = {
      createElement: () => ({
        width: 256, height: 256,
        getContext: () => ({ fillStyle: "", fillRect: () => {} }),
      }),
    };
    try {
      const scene = new THREE.Scene();
      const world = new World(scene);
      scene.updateMatrixWorld(true);
      const raycaster = new THREE.Raycaster();
      let fired = 0;
      const bm = new BotManager(scene, world, raycaster, {
        onBotFire: () => { fired++; },
        onBotKilled: () => {},
      });

      // Place bot directly behind wall { x: 0, z: -9, w: 7, d: 0.8, h: 1.25 } or { x: -8, z: -4, w: 1.2, d: 12, h: 2.8 }
      // Wall at x=-8, z=-4 spans x in [-8.6, -7.4], z in [-10, +2], height 2.8m.
      // Bot at (-10, -4) facing +X toward player at (-6, -4): LOS is 100% blocked by 2.8m solid wall!
      const bot1 = bm.spawnBot(100, "defenders", "hard", "entry", { x: -10, z: -4 }, "pistol");
      bot1.getGroup().lookAt(new THREE.Vector3(-6, 0, -4));
      const blocked = !world.lineOfSight(new THREE.Vector3(-10, 1.5, -4), new THREE.Vector3(-6, 1.5, -4), raycaster);
      expect(blocked).toBe(true);

      // Step bot -> bot STILL perceives player through the solid wall and fires!
      for (let i = 0; i < 60; i++) bm.update(1 / 60, new THREE.Vector3(-6, 0, -4), true);
      expect(fired).toBeGreaterThan(0);

      // Kill Round-1 bot 100, then spawn Round-2 bot ALSO with id=100 (as boot.ts:526 does) without dispose()
      expect(bm.damageBot(100, 999, false)).toBe(true);
      expect(bot1.isAlive).toBe(false);

      const bot2 = bm.spawnBot(100, "defenders", "hard", "entry", { x: 0, z: 0 }, "rifle");
      expect(bot2.isAlive).toBe(true);
      // Shooting Round-2 bot 100 fails because bm.bots.find(b => b.id === 100) hits dead bot1!
      expect(bm.damageBot(100, 999, true)).toBe(false);
      expect(bot2.isAlive).toBe(true);
      expect(bot2.hpValue).toBe(100);
    } finally {
      (globalThis as any).document = origDoc;
    }
  });
});
