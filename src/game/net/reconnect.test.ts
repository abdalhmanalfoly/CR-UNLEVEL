import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { io, type Socket } from "socket.io-client";

const port = 31472;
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

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("server lifecycle and reconnects (BUG-040)", () => {
  const clients: Client[] = [];
  const client = async () => { const c = new Client(); clients.push(c); await c.connected(); return c; };

  beforeAll(async () => {
    process.env.PORT = String(port);
    delete process.env.CLIENT_ORIGIN;
    process.env.SANDLINE_BUY_SECONDS = "30";
    serverRef = await import("../../../server/index.ts");
    await pause(250);
  });

  afterAll(async () => {
    for (const c of clients) c.socket.disconnect();
    serverRef?.io?.close();
  });

  it("answers GET /healthz with 200", async () => {
    const res = await fetch(`http://localhost:${port}/healthz`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect((await fetch(`http://localhost:${port}/nope`)).status).toBe(404);
  });

  it("lets a dropped player take their seat back mid-match with the reconnect token", async () => {
    const a = await client();
    const b = await client();
    a.emit({ type: "create_room", roomName: "Blip", playerName: "Alpha" });
    const created = await a.next("room_created");
    expect(typeof created.reconnectToken).toBe("string");
    expect(created.reconnectToken.length).toBeGreaterThan(20);
    b.emit({ type: "join_room", roomCode: created.roomCode.toLowerCase(), playerName: "Bravo" });
    const joined = await b.next("room_joined");
    expect(joined.roomCode).toBe(created.roomCode);
    expect(joined.reconnectToken).not.toBe(created.reconnectToken);
    a.emit({ type: "set_ready", ready: true });
    b.emit({ type: "set_ready", ready: true });
    await pause(150);
    a.emit({ type: "start_match" });
    await a.next("match_start");
    await b.next("match_start");

    // Bravo's connection drops; a plain join is refused because the match is running.
    b.socket.disconnect();
    await a.next("player_left");
    const fresh = await client();
    fresh.emit({ type: "join_room", roomCode: created.roomCode, playerName: "Bravo" });
    expect((await fresh.next("error")).message).toBe("Match already in progress");

    // A wrong token is refused too.
    fresh.emit({ type: "rejoin_room", roomCode: created.roomCode, reconnectToken: "x".repeat(32) });
    expect((await fresh.next("error")).message).toBe("Rejoin failed");

    // The right token gives back the same seat.
    fresh.emit({ type: "rejoin_room", roomCode: created.roomCode, reconnectToken: joined.reconnectToken });
    const back = await fresh.next("room_joined");
    expect(back.rejoined).toBe(true);
    expect(back.playerId).toBe(joined.playerId);
    expect(back.team).toBe(joined.team);
    expect(back.reconnectToken).not.toBe(joined.reconnectToken); // tokens are single use
    expect((await fresh.next("round_state")).round).toBe(1);
    const seen = await a.next("player_joined");
    expect(seen.player.id).toBe(joined.playerId);

    // Rejoining during the buy phase stands the player back up for the round.
    expect(seen.player.alive).toBe(true);

    // The new socket now speaks for the player.
    fresh.emit({ type: "chat", message: "back" });
    const chat = await a.next("chat");
    expect(chat.playerId).toBe(joined.playerId);

    // The old token no longer works.
    const thief = await client();
    thief.emit({ type: "rejoin_room", roomCode: created.roomCode, reconnectToken: joined.reconnectToken });
    expect((await thief.next("error")).message).toBe("Rejoin failed");
  });

  it("never shows reconnect tokens to other players", async () => {
    const a = await client();
    const b = await client();
    a.emit({ type: "create_room", roomName: "Private", playerName: "Host" });
    const created = await a.next("room_created");
    b.emit({ type: "join_room", roomCode: created.roomCode, playerName: "Guest" });
    const joined = await b.next("room_joined");
    await pause(150);
    const seenByA = JSON.stringify(a.messages);
    const seenByB = JSON.stringify(b.messages.concat([joined.players]));
    expect(seenByA).not.toContain(joined.reconnectToken);
    expect(seenByB).not.toContain(created.reconnectToken);
  });
});
