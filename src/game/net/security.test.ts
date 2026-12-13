import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { io, type Socket } from "socket.io-client";

const port = 31339;
let serverRef: any;

class Client {
  socket: Socket;
  messages: any[] = [];
  constructor() {
    this.socket = io(`http://localhost:${port}`, { transports: ["websocket"] });
    this.socket.on("message", (m: any) => this.messages.push(m));
  }
  emit(m: unknown) { this.socket.emit("message", m); }
  async next(type: string, timeout = 3000): Promise<any> {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const i = this.messages.findIndex((m) => m?.type === type);
      if (i >= 0) return this.messages.splice(i, 1)[0];
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`timed out waiting for ${type}`);
  }
  async connected() {
    if (!this.socket.connected) await new Promise<void>((r) => this.socket.once("connect", () => r()));
  }
}

describe("server boundary validation (BUG-017)", () => {
  const clients: Client[] = [];
  const client = async () => { const c = new Client(); clients.push(c); await c.connected(); return c; };

  beforeAll(async () => {
    process.env.PORT = String(port);
    delete process.env.CLIENT_ORIGIN;
    serverRef = await import("../../../server/index.ts");
    await new Promise((r) => setTimeout(r, 250));
  });

  afterAll(async () => {
    for (const c of clients) c.socket.disconnect();
    serverRef?.io?.close();
  });

  it("does not leak a room's invite code to sockets outside it", async () => {
    const spy = await client();
    const host = await client();
    host.emit({ type: "create_room", roomName: "SecretLobby", playerName: "Host" });
    const created = await host.next("room_created");
    expect(created.roomCode).toMatch(/^[A-Z0-9]{6}$/);
    const list = await spy.next("room_list");
    const text = JSON.stringify(list);
    expect(text).toContain("SecretLobby");
    expect(text).not.toContain(created.roomCode);
    expect(text).not.toContain(host.socket.id);
  });

  it("rejects out-of-range maxPlayers", async () => {
    for (const maxPlayers of [-1, 0, 1, 11, 999, 2.5, "4", null]) {
      const c = await client();
      c.emit({ type: "create_room", roomName: "R", playerName: "P", maxPlayers });
      // null falls back to the default of 10 players, like a missing value.
      if (maxPlayers === null) { await c.next("room_created"); continue; }
      const err = await c.next("error");
      expect(err.message).toMatch(/maxPlayers/);
    }
  });

  it("caps oversized names and rejects invalid teams and ready values", async () => {
    const c = await client();
    c.emit({ type: "create_room", roomName: "x".repeat(5000), playerName: "y".repeat(5000) });
    const created = await c.next("room_created");
    expect(created.playerName.length).toBeLessThanOrEqual(32);

    c.emit({ type: "set_team", team: "spectator" });
    expect((await c.next("error")).message).toBe("Invalid team");
    c.emit({ type: "set_ready", ready: "yes" });
    expect((await c.next("error")).message).toBe("Invalid ready value");
  });

  it("does not combine a wildcard origin with credentials", async () => {
    const res = await fetch(`http://localhost:${port}/socket.io/?EIO=4&transport=polling`, {
      headers: { Origin: "https://evil.example" },
    });
    const allow = res.headers.get("access-control-allow-origin");
    expect(allow === null || allow === "http://localhost:3000").toBe(true);
    expect(allow).not.toBe("*");
    expect(res.headers.get("access-control-allow-credentials")).not.toBe("true");
  });
  it("frees the lobby slot and team place of a player who disconnects (BUG-026)", async () => {
    const host = await client();
    host.emit({ type: "create_room", roomName: "Revolving", playerName: "Host", maxPlayers: 2 });
    const created = await host.next("room_created");
    for (let i = 0; i < 5; i++) {
      const guest = await client();
      guest.emit({ type: "join_room", roomCode: created.roomCode, playerName: `Guest${i}` });
      const joined = await guest.next("room_joined");
      expect(joined.team).not.toBe(created.team); // 1v1, so always the other side
      guest.socket.disconnect();
      await host.next("player_left");
    }
    const last = await client();
    last.emit({ type: "join_room", roomCode: created.roomCode, playerName: "Last" });
    const joined = await last.next("room_joined");
    expect(joined.players).toHaveLength(2);
  });

  it("hands the host role on when the host disconnects", async () => {
    const host = await client();
    host.emit({ type: "create_room", roomName: "HostDrop", playerName: "Host" });
    const created = await host.next("room_created");
    const guest = await client();
    guest.emit({ type: "join_room", roomCode: created.roomCode, playerName: "Guest" });
    await guest.next("room_joined");
    host.socket.disconnect();
    const changed = await guest.next("host_changed");
    expect(changed.newHostId).toBe(guest.socket.id);
  });
});
