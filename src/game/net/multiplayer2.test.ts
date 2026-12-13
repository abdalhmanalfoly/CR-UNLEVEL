import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { io, type Socket } from "socket.io-client";

let serverRef: any;
const port = 31338;

// A socket wrapper that never misses a server message: every "message"
// payload is queued on connect, and waitFor drains the queue first.
class TestClient {
  socket: Socket;
  queue: any[] = [];
  handlers: Array<(msg: any) => void> = [];
  connected = false;

  constructor(url: string) {
    this.socket = io(url, { transports: ["websocket", "polling"] });
    this.socket.on("connect", () => { this.connected = true; });
    this.socket.on("disconnect", () => { this.connected = false; });
    this.socket.on("message", (msg: any) => {
      this.queue.push(msg);
      for (const h of this.handlers) h(msg);
    });
  }

  waitFor(type: string): Promise<any> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.handlers = this.handlers.filter((h) => h !== handler);
        reject(new Error(`timed out waiting for server event "${type}"`));
      }, 10000);
      const handler = (msg: any) => {
        if (msg && msg.type === type) {
          clearTimeout(timeout);
          this.handlers = this.handlers.filter((h) => h !== handler);
          const idx = this.queue.indexOf(msg);
          if (idx >= 0) this.queue.splice(idx, 1);
          resolve(msg);
          return;
        }
      };
      for (const msg of this.queue) {
        if (msg && msg.type === type) {
          clearTimeout(timeout);
          this.handlers = this.handlers.filter((h) => h !== handler);
          const idx = this.queue.indexOf(msg);
          if (idx >= 0) this.queue.splice(idx, 1);
          resolve(msg);
          return;
        }
      }
      this.handlers.push(handler);
    });
  }

  /** Resolves if NO message of `type` arrives within `ms`; rejects if one does. */
  expectNo(type: string, ms = 800): Promise<void> {
    return new Promise((resolve, reject) => {
      const before = this.queue.filter((m) => m && m.type === type).length;
      const timeout = setTimeout(() => {
        this.handlers = this.handlers.filter((h) => h !== handler);
        const after = this.queue.filter((m) => m && m.type === type).length;
        if (after === before) resolve();
        else reject(new Error(`unexpected "${type}" message arrived`));
      }, ms);
      const handler = (msg: any) => {
        if (msg && msg.type === type) {
          clearTimeout(timeout);
          this.handlers = this.handlers.filter((h) => h !== handler);
          reject(new Error(`unexpected "${type}" message arrived`));
        }
      };
      this.handlers.push(handler);
    });
  }

  /** Waits for a round_state broadcast with the given state, skipping earlier states. */
  async waitForRoundState(state: string): Promise<any> {
    for (;;) {
      const msg = await this.waitFor("round_state");
      if (msg.state === state) return msg;
    }
  }

  waitForRoster(size: number): Promise<any> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.handlers = this.handlers.filter((h) => h !== handler);
        reject(new Error(`timed out waiting for roster of ${size}`));
      }, 10000);
      const handler = (msg: any) => {
        if (msg && msg.type === "player_list" && msg.players && msg.players.length === size) {
          clearTimeout(timeout);
          this.handlers = this.handlers.filter((h) => h !== handler);
          const idx = this.queue.indexOf(msg);
          if (idx >= 0) this.queue.splice(idx, 1);
          resolve(msg);
          return;
        }
      };
      for (const msg of this.queue) {
        if (msg && msg.type === "player_list" && msg.players && msg.players.length === size) {
          clearTimeout(timeout);
          this.handlers = this.handlers.filter((h) => h !== handler);
          const idx = this.queue.indexOf(msg);
          if (idx >= 0) this.queue.splice(idx, 1);
          resolve(msg);
          return;
        }
      }
      this.handlers.push(handler);
    });
  }

  emit(message: any): void {
    this.socket.emit("message", message);
  }

  disconnect(): void {
    try { this.socket.disconnect(); } catch {}
  }
}

function waitForConnect(client: TestClient): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("timed out waiting for connect")), 8000);
    if (client.connected) { clearTimeout(timeout); resolve(); return; }
    client.socket.on("connect", () => { clearTimeout(timeout); resolve(); });
    client.socket.on("connect_error", (err: any) => { clearTimeout(timeout); reject(err); });
  });
}

describe("SANDLINE multiplayer combat, respawn and weapons", () => {
  let a: TestClient;
  let b: TestClient;
  let roomCode = "";

  async function startMatchInRoom(roomName: string, playerA: string, playerB: string): Promise<void> {
    // Leave any room left over from a previous test so we can create/join fresh.
    a.emit({ type: "leave_room" });
    b.emit({ type: "leave_room" });
    await new Promise((r) => setTimeout(r, 150));
    // Drop stale queued messages from the previous room so every waitFor below
    // observes the fresh room only.
    a.queue = [];
    b.queue = [];

    a.emit({ type: "create_room", roomName, playerName: playerA });
    const created = await a.waitFor("room_created");
    expect(created.roomCode).toBeTruthy();
    expect(created.playerId).toBe(a.socket.id);
    roomCode = created.roomCode;

    b.emit({ type: "join_room", roomCode, playerName: playerB });
    const joined = await b.waitFor("room_joined");
    expect(joined.roomCode).toBe(roomCode);
    expect(joined.playerId).toBe(b.socket.id);

    await a.waitForRoster(2);
    await b.waitForRoster(2);

    a.emit({ type: "set_ready", ready: true });
    b.emit({ type: "set_ready", ready: true });
    // Let both set_ready messages propagate to the server before starting.
    await new Promise((r) => setTimeout(r, 200));

    a.emit({ type: "start_match" });
    const started = await a.waitFor("match_start");
    expect(started.players.length).toBe(2);
    await b.waitFor("match_start");
  }

  beforeAll(async () => {
    process.env.PORT = String(port);
    // Short round phases so the tests can reach live combat quickly.
    process.env.SANDLINE_BUY_SECONDS = "1.5";
    // Enough money to buy the rifle and the sniper in the same buy phase.
    process.env.SANDLINE_START_CREDITS = "10000";
    process.env.SANDLINE_FREEZE_SECONDS = "0.2";
    process.env.SANDLINE_ROUND_END_SECONDS = "0.5";
    serverRef = await import("../../../server/index.ts");
    await new Promise((r) => setTimeout(r, 250));
    a = new TestClient(`http://localhost:${port}`);
    b = new TestClient(`http://localhost:${port}`);
    await Promise.all([waitForConnect(a), waitForConnect(b)]);
  });

  afterAll(async () => {
    a.disconnect();
    b.disconnect();
    try { serverRef.io.close(); } catch {}
    try { serverRef.httpServer.close(); } catch {}
    await new Promise((r) => setTimeout(r, 250));
  });

  it("weapon switching: only owned weapons can be equipped, purchases are validated, switches broadcast to both clients", async () => {
    await startMatchInRoom("Weapon Room", "Alpha", "Beta");

    // Invalid or unowned weapon ids must produce no weapon_switched event.
    a.emit({ type: "player_input", moveX: 0, moveZ: 0, yaw: 0, pitch: 0, fire: false, aim: false, reload: false, switchWeapon: "nonexistent", jump: false, timestamp: Date.now() });
    a.emit({ type: "player_input", moveX: 0, moveZ: 0, yaw: 0, pitch: 0, fire: false, aim: false, reload: false, switchWeapon: "sniper", jump: false, timestamp: Date.now() });
    await a.expectNo("weapon_switched", 500);
    await b.expectNo("weapon_switched", 100);

    // Prototype names are not items: credits stay intact and an error comes back.
    a.emit({ type: "purchase", item: "toString" });
    const err = await a.waitFor("error");
    expect(err.message).toBe("Unknown item");

    // Buying the rifle equips it and both clients are notified.
    a.emit({ type: "purchase", item: "rifle" });
    const rifleA = await a.waitFor("weapon_switched");
    const rifleB = await b.waitFor("weapon_switched");
    expect(rifleA.playerId).toBe(a.socket.id);
    expect(rifleA.weapon).toBe("rifle");
    expect(rifleB.weapon).toBe("rifle");
    const credits = await a.waitFor("score_update");
    expect(credits.credits).toBe(10000 - 1500);

    // Switching back to the pistol (always owned) is broadcast too.
    a.emit({ type: "player_input", moveX: 0, moveZ: 0, yaw: 0, pitch: 0, fire: false, aim: false, reload: false, switchWeapon: "pistol", jump: false, timestamp: Date.now() });
    const pistolA = await a.waitFor("weapon_switched");
    const pistolB = await b.waitFor("weapon_switched");
    expect(pistolA.weapon).toBe("pistol");
    expect(pistolB.weapon).toBe("pistol");
  });

  it("combat: authoritative sniper hit kills the target, ends the round, and both respawn for round 2; aiming away misses", async () => {
    await startMatchInRoom("Combat Room", "Alpha", "Beta");

    // Buy and equip the sniper (one body shot deals 110 damage, enough to kill from full health).
    a.emit({ type: "purchase", item: "sniper" });
    await a.waitFor("weapon_switched");
    await b.waitFor("weapon_switched");

    // Shots only count once the round is live.
    await a.waitForRoundState("active");
    await b.waitForRoundState("active");

    // Alpha aims straight at Beta (spawns: attackers [-17,-13], defenders [16,-12]) and fires
    // at eye level. Forward is (-sin yaw, -cos yaw), so yaw = atan2(-dx, -dz). The shot passes
    // over the low crate at (15,-13) and hits Beta in the head.
    const aimYaw = Math.atan2(-(16 - -17), -(-12 - -13));
    a.emit({
      type: "player_input", moveX: 0, moveZ: 0, yaw: aimYaw, pitch: 0,
      fire: true, aim: false, reload: false, switchWeapon: undefined, jump: false, timestamp: Date.now(),
    });

    const validatedA = await a.waitFor("shoot_validated");
    expect(validatedA.shooterId).toBe(a.socket.id);
    expect(validatedA.hit).toBe(true);
    expect(validatedA.targetId).toBe(b.socket.id);
    expect(typeof validatedA.damage).toBe("number");
    expect(validatedA.damage).toBeGreaterThanOrEqual(100);

    const validatedB = await b.waitFor("shoot_validated");
    expect(validatedB.hit).toBe(true);
    expect(validatedB.targetId).toBe(b.socket.id);

    // Both clients observe the death.
    const diedA = await a.waitFor("player_died");
    expect(diedA.victimId).toBe(b.socket.id);
    expect(diedA.killerId).toBe(a.socket.id);
    const diedB = await b.waitFor("player_died");
    expect(diedB.victimId).toBe(b.socket.id);

    // Score state updates on both clients.
    // (Earlier score_update messages came from the sniper purchase; skip to the kill.)
    let scoreA = await a.waitFor("score_update");
    while (scoreA.kills < 1) scoreA = await a.waitFor("score_update");
    expect(scoreA.playerId).toBe(a.socket.id);
    expect(scoreA.kills).toBeGreaterThanOrEqual(1);
    // The kill pays the kill reward (10000 - 2400 for the sniper + 150).
    expect(scoreA.credits).toBe(10000 - 2400 + 150);
    // The victim's death count is broadcast straight away, not on respawn.
    let victimScore = await b.waitFor("score_update");
    while (victimScore.playerId !== b.socket.id) victimScore = await b.waitFor("score_update");
    expect(victimScore.deaths).toBe(1);

    // Eliminating the only defender ends the round for the attackers.
    const endingA = await a.waitForRoundState("ending");
    expect(endingA.teamScores.attackers).toBe(1);
    // Round income: the winner gets the win reward on top.
    let roundPay = await a.waitFor("score_update");
    while (roundPay.playerId !== a.socket.id || roundPay.credits === scoreA.credits) roundPay = await a.waitFor("score_update");
    expect(roundPay.credits).toBe(10000 - 2400 + 150 + 1400);
    await b.waitForRoundState("ending");

    // Round 2 starts: the victim is spawned again and both clients are notified.
    const nextRound = await a.waitForRoundState("buy");
    expect(nextRound.round).toBe(2);
    let spawned = await a.waitFor("player_spawned");
    while (spawned.playerId !== b.socket.id) spawned = await a.waitFor("player_spawned");
    expect(spawned.health).toBe(100);
    await a.waitForRoundState("active");
    await b.waitForRoundState("active");

    // Negative: aiming away from a live target produces a miss.
    a.emit({
      type: "player_input", moveX: 0, moveZ: 0, yaw: 0, pitch: 0,
      fire: true, aim: false, reload: false, switchWeapon: undefined, jump: false, timestamp: Date.now(),
    });
    const missA = await a.waitFor("shoot_validated");
    expect(missA.hit).toBe(false);
    expect(missA.targetId).toBeNull();
    const missB = await b.waitFor("shoot_validated");
    expect(missB.hit).toBe(false);
  });
  it("semi-automatic fire needs a fresh press and reloads take time (BUG-024)", async () => {
    await startMatchInRoom("Trigger Room", "Alpha", "Beta");
    await a.waitForRoundState("active");
    const input = (extra: Record<string, unknown>) => a.emit({
      type: "player_input", moveX: 0, moveZ: 0, yaw: 0, pitch: 0, fire: false, aim: false,
      reload: false, switchWeapon: undefined, jump: false, timestamp: Date.now(), ...extra,
    });

    // Press: one pistol shot.
    input({ fire: true });
    const first = await a.waitFor("shoot_validated");
    // Still held after the fire interval: the semi-automatic pistol does not fire again.
    await new Promise((r) => setTimeout(r, 250));
    input({ fire: true });
    await a.expectNo("shoot_validated", 400);
    // Release and press again: a second shot.
    input({ fire: false });
    input({ fire: true });
    const second = await a.waitFor("shoot_validated");
    expect(second.ammo).toBe(first.ammo - 1);
    input({ fire: false });

    // Reloading does not refill the magazine at once...
    input({ reload: true });
    input({});
    await a.expectNo("reloaded", 600);
    // ...only after the pistol's 1.4 s reload time.
    await new Promise((r) => setTimeout(r, 1000));
    input({});
    const reloaded = await a.waitFor("reloaded");
    expect(reloaded.ammo).toBe(12);
  });
  it("announces new players and relays chat inside the room (BUG-025)", async () => {
    a.emit({ type: "leave_room" });
    b.emit({ type: "leave_room" });
    await new Promise((r) => setTimeout(r, 150));
    a.queue = [];
    b.queue = [];
    a.emit({ type: "create_room", roomName: "Chat Room", playerName: "Alpha" });
    const created = await a.waitFor("room_created");
    b.emit({ type: "join_room", roomCode: created.roomCode, playerName: "Beta" });
    await b.waitFor("room_joined");

    const joined = await a.waitFor("player_joined");
    expect(joined.player.id).toBe(b.socket.id);
    expect(joined.player.name).toBe("Beta");
    await b.expectNo("player_joined", 300);

    b.emit({ type: "chat", message: "  hello\u0007 team  " });
    const chatA = await a.waitFor("chat");
    expect(chatA).toMatchObject({ playerId: b.socket.id, playerName: "Beta", message: "hello team" });
    await b.waitFor("chat");

    b.emit({ type: "chat", message: 42 });
    expect((await b.waitFor("error")).message).toBe("Invalid chat message");
  });
});
