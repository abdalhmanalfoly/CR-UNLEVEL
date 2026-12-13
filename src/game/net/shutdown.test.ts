import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));

// Runs in its own process: start the server, leave a room empty, close the server,
// and report how long the process takes to exit on its own.
const script = `
import { io as connect } from "socket.io-client";
const server = await import("./server/index.ts");
await new Promise((r) => server.httpServer.listening ? r() : server.httpServer.once("listening", r));
const socket = connect("http://127.0.0.1:" + process.env.PORT, { transports: ["websocket"] });
await new Promise((r) => socket.once("connect", r));
socket.emit("message", { type: "create_room", roomName: "Exit", playerName: "Host" });
await new Promise((r) => socket.on("message", (m) => m.type === "room_created" && r()));
socket.disconnect();
await new Promise((r) => setTimeout(r, 100)); // the server schedules its empty-room timer
server.io.close();
process.stdout.write("closed " + Date.now() + "\\n");
`;

describe("server shutdown (BUG-036)", () => {
  it("exits promptly after the last client leaves and the server closes", async () => {
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
      cwd: root,
      env: { ...process.env, PORT: "31471", CLIENT_ORIGIN: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    const exitedAt = await new Promise<number>((resolve, reject) => {
      const killer = setTimeout(() => { child.kill(); reject(new Error(`server still running after 5 s:\n${out}`)); }, 5000);
      child.on("exit", () => { clearTimeout(killer); resolve(Date.now()); });
    });
    const closed = /closed (\d+)/.exec(out);
    expect(closed, out).not.toBeNull();
    expect(exitedAt - Number(closed![1])).toBeLessThan(1000);
  }, 15000);

  it("shuts down cleanly on SIGTERM (BUG-040)", async () => {
    const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
      cwd: root,
      env: { ...process.env, PORT: "31473", CLIENT_ORIGIN: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`server did not start:\n${out}`)), 10000);
      child.stdout.on("data", () => { if (out.includes("listening on port")) { clearTimeout(timeout); resolve(); } });
    });
    const health = await fetch("http://localhost:31473/healthz");
    expect(health.status).toBe(200);

    const sentAt = Date.now();
    child.kill("SIGTERM");
    const code = await new Promise<number | null>((resolve, reject) => {
      const killer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("no exit after SIGTERM")); }, 5000);
      child.on("exit", (c) => { clearTimeout(killer); resolve(c); });
    });
    expect(code).toBe(0);
    expect(Date.now() - sentAt).toBeLessThan(2000);
    expect(out).toContain("SIGTERM received");
  }, 20000);
});
