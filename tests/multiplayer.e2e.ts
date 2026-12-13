import { test, expect, type Page } from "@playwright/test";

const SERVER = "http://localhost:31339";
const CLIENT = "http://localhost:3000";

type Vec3 = { x: number; y: number; z: number };

/** Shape of the client the game exposes on window for tests (see src/game/net/client.ts). */
type TestNetClient = {
  myPlayerId: string | null;
  isConnected: boolean;
  setReady(ready: boolean): void;
  startMatch(): void;
  sendPlayerInput(input: Record<string, unknown>): void;
  onMatchStart?: (...args: unknown[]) => void;
  onRoundState?: (state: string, ...rest: unknown[]) => void;
  onPlayerUpdated?: (playerId: string, updates: { position?: Vec3 }) => void;
};

type TestWindow = Window & {
  __roomCode?: string;
  __networkClient?: TestNetClient;
  __e2e?: { matchStarted: boolean; roundState: string | null; positions: Record<string, Vec3> };
};

function gameUrl(name: string, room?: string): string {
  const params = new URLSearchParams({ mp: "1", server: SERVER, name });
  if (room) params.set("room", room);
  return `${CLIENT}/?${params.toString()}`;
}

/** Waits for the client to report a room code (a real function, so errors surface instead of being swallowed). */
async function waitForRoomCode(page: Page): Promise<string> {
  const handle = await page.waitForFunction(() => (window as TestWindow).__roomCode ?? null, undefined, { timeout: 15000 });
  return (await handle.jsonValue()) as string;
}

/**
 * Wraps the game's own network handlers so the test can observe events
 * without replacing the game's behaviour.
 */
async function instrument(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as TestWindow;
    const client = w.__networkClient!;
    const state = { matchStarted: false, roundState: null as string | null, positions: {} as Record<string, Vec3> };
    w.__e2e = state;
    const prevStart = client.onMatchStart;
    client.onMatchStart = (...args: unknown[]) => { state.matchStarted = true; prevStart?.(...args); };
    const prevRound = client.onRoundState;
    client.onRoundState = (s: string, ...rest: unknown[]) => { state.roundState = s; prevRound?.(s, ...rest); };
    const prevUpdate = client.onPlayerUpdated;
    client.onPlayerUpdated = (pid, updates) => {
      if (updates?.position) state.positions[pid] = { ...updates.position };
      prevUpdate?.(pid, updates);
    };
  });
}

test.beforeEach(async ({ page }) => {
  page.on("console", (msg) => console.log("[PAGE CONSOLE]", msg.type(), msg.text()));
  page.on("pageerror", (err) => console.log("[PAGE ERROR]", err.message));
});

test("two browser clients connect to the same multiplayer room and start a match", async ({ page, browser }) => {
  // Client A creates a room (no room param -> onConnect creates one).
  await page.goto(gameUrl("Alpha"), { waitUntil: "domcontentloaded" });
  const roomCode = await waitForRoomCode(page);
  expect(roomCode.length).toBeGreaterThan(0);
  const aPlayerId = await page.evaluate(() => (window as TestWindow).__networkClient!.myPlayerId);
  expect(typeof aPlayerId).toBe("string");
  await instrument(page);

  // Client B joins the same room.
  const contextB = await browser.newContext();
  const pageB = await contextB.newPage();
  await pageB.goto(gameUrl("Beta", roomCode), { waitUntil: "domcontentloaded" });
  expect(await waitForRoomCode(pageB)).toBe(roomCode);
  const bPlayerId = await pageB.evaluate(() => (window as TestWindow).__networkClient!.myPlayerId);
  expect(typeof bPlayerId).toBe("string");
  expect(bPlayerId).not.toBe(aPlayerId);
  await instrument(pageB);

  expect(await page.evaluate(() => (window as TestWindow).__networkClient!.isConnected)).toBe(true);
  expect(await pageB.evaluate(() => (window as TestWindow).__networkClient!.isConnected)).toBe(true);

  // Both players ready up, then the host starts the match; both clients observe match_start.
  await page.evaluate(() => (window as TestWindow).__networkClient!.setReady(true));
  await pageB.evaluate(() => (window as TestWindow).__networkClient!.setReady(true));
  // Retry the start until the server has registered both ready flags.
  await expect.poll(async () => {
    await page.evaluate(() => (window as TestWindow).__networkClient!.startMatch());
    return page.evaluate(() => (window as TestWindow).__e2e!.matchStarted);
  }, { timeout: 10000 }).toBe(true);
  await pageB.waitForFunction(() => (window as TestWindow).__e2e!.matchStarted === true);

  // Movement is only accepted in the live round, after the (shortened) buy and freeze phases.
  await page.waitForFunction(() => (window as TestWindow).__e2e!.roundState === "active", undefined, { timeout: 15000 });

  // Client A walks forward for about a second; client B sees A's authoritative position move.
  const startHandle = await pageB.waitForFunction(
    (pid) => (window as TestWindow).__e2e!.positions[pid] ?? null,
    aPlayerId as string,
    { timeout: 15000 },
  );
  const start = (await startHandle.jsonValue()) as Vec3;
  await page.evaluate(async () => {
    const client = (window as TestWindow).__networkClient!;
    for (let i = 0; i < 20; i++) {
      client.sendPlayerInput({ moveX: 0, moveZ: 1, yaw: 0, pitch: 0, fire: false, aim: false, reload: false, jump: false, timestamp: Date.now() });
      await new Promise((r) => setTimeout(r, 50));
    }
  });
  await expect.poll(async () => {
    const pos = await pageB.evaluate((pid) => (window as TestWindow).__e2e!.positions[pid] ?? null, aPlayerId as string);
    return pos ? Math.hypot(pos.x - start.x, pos.z - start.z) : 0;
  }, { timeout: 10000 }).toBeGreaterThan(0.1);

  await contextB.close();
});

test("clients in different rooms are isolated", async ({ browser }) => {
  const contextA = await browser.newContext();
  const pageA = await contextA.newPage();
  await pageA.goto(gameUrl("Gamma"), { waitUntil: "domcontentloaded" });
  const roomA = await waitForRoomCode(pageA);

  const contextB = await browser.newContext();
  const pageB = await contextB.newPage();
  await pageB.goto(gameUrl("Delta", roomA), { waitUntil: "domcontentloaded" });
  expect(await waitForRoomCode(pageB)).toBe(roomA);

  // A third client creates its own room and must get a different room code.
  const contextC = await browser.newContext();
  const pageC = await contextC.newPage();
  await pageC.goto(gameUrl("Epsilon"), { waitUntil: "domcontentloaded" });
  const roomC = await waitForRoomCode(pageC);
  expect(roomC).not.toBe(roomA);

  await contextA.close();
  await contextB.close();
  await contextC.close();
});
