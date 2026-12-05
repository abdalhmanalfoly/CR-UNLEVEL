/**
 * AUDIT REPRO — Headless Chrome runtime verification of client physics, collision,
 * pause state, weapon/economy/buy bugs, and subpath WASM loading failure.
 * Serves existing `dist/` build read-only on an ephemeral port. Modifies nothing.
 */
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const DIST = join(ROOT, "dist");
const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".png": "image/png", ".json": "application/json",
  ".wasm": "application/wasm", ".glb": "model/gltf-binary",
};

// Serve DIST both at "/" AND mounted under "/subpath/" to test base: './' vs '/rapier_wasm3d_bg.wasm'
const requests404 = [];
const server = createServer(async (req, res) => {
  try {
    let raw = req.url.split("?")[0];
    if (raw.startsWith("/subpath/")) raw = raw.slice("/subpath".length);
    if (raw === "/" || raw === "/subpath") raw = "/index.html";
    const file = resolve(DIST, "." + decodeURIComponent(raw));
    if (file !== DIST && !file.startsWith(DIST + sep)) { res.writeHead(403).end(); return; }
    const data = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
    res.end(data);
  } catch {
    requests404.push(req.url);
    res.writeHead(404).end();
  }
});

await new Promise((r) => server.listen(0, r));
const port = server.address().port;

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  args: ["--no-sandbox", "--disable-gpu-sandbox", "--use-gl=swiftshader"],
});

const results = {};

// --- Scenario 1: Normal root deployment "/" ---
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
await page.waitForFunction(() => window.__GAME_READY__ === true, null, { timeout: 8000 });
await page.waitForTimeout(600);

// 1a) Check missing pistol GLB 404
results.missingPistol404 = requests404.includes("/assets/weapons/pistol/model.glb");

// 1b) Start match via Space
await page.keyboard.press("Space");
await page.waitForTimeout(500);
const posAfter500ms = await page.evaluate(() => window.__gameProbe());
const dbgStart = await page.evaluate(() => ({
  dbg: window.__gameDebug(),
  ammo: document.getElementById("ammo")?.textContent,
  timer: document.getElementById("timer")?.textContent,
  mode: document.body.dataset.mode,
}));
results.freeFallYAfter500ms = posAfter500ms.y; // should be < 0 (fell through floor!)
results.initialModeOverrodeBuy = dbgStart.mode === "playing" && dbgStart.timer === "01:15";

// 1c) Try firing during the hidden 20s "buy" state -> gun cannot fire (ammo stays 12, lastShot stays "none")
await page.evaluate(() => {
  // Dispatch mousedown won't fire without pointerLock, so check state directly via synthetic Space/W & check round timer
});

// 1d) Hold Space in mid-air below the map -> isPlayerGrounded() self-hits own collider, jetpacking UPWARD!
const yBeforeJump = (await page.evaluate(() => window.__gameProbe())).y;
await page.keyboard.down("Space");
await page.waitForTimeout(450);
await page.keyboard.up("Space");
const yAfterJump = (await page.evaluate(() => window.__gameProbe())).y;
results.midAirJetpack = { yBeforeJump, yAfterJump, climbedInMidAir: yAfterJump > yBeforeJump };

// 1e) Walk straight past perimeter wall (z = 17.6, GAME.MAP_Z = 17) by holding S (backward +Z from z=13.5) for 1.2s!
await page.keyboard.down("KeyS");
await page.waitForTimeout(1200);
await page.keyboard.up("KeyS");
const posPastWall = await page.evaluate(() => window.__gameProbe());
results.walkedOutOfMapBounds = { z: posPastWall.z, passedPerimeterWallAt17: posPastWall.z > 18.0 };

// 1f) Pause via Escape -> physics & roundManager keep ticking while paused!
await page.keyboard.press("Escape");
await page.waitForTimeout(100);
const pausedState1 = await page.evaluate(() => ({ mode: document.body.dataset.mode, y: window.__gameProbe().y }));
await page.waitForTimeout(500);
const pausedState2 = await page.evaluate(() => ({ mode: document.body.dataset.mode, y: window.__gameProbe().y }));
results.fallsWhilePaused = {
  mode: pausedState1.mode,
  y1: pausedState1.y,
  y2: pausedState2.y,
  fellDuringPause: pausedState2.y < pausedState1.y - 1.0,
};

// 1g) Resume, call winRound() during hidden Round-1 "buy" phase -> kills all 4 bots (enemies=0, +$600 -> $1400),
//     yet round DOES NOT END because roundManager.stateName === "buy" !== "active"!
await page.click("#resume-btn");
await page.evaluate(() => window.__gameTest.winRound());
await page.waitForTimeout(300);
results.eliminatingAllBotsInRound1DoesNotEndRound = await page.evaluate(() => ({
  enemies: window.__gameDebug().enemies,
  credits: window.__gameDebug().credits,
  mode: document.body.dataset.mode,
  bannerActive: document.getElementById("round-banner")?.classList.contains("active"),
}));

// Now call loseRound() (which calls endRound without checking stateName === "active") ->
// wait ~16.5s (8s ending + 8s sideSwitch) -> jumps from Round 1 directly to Round 3 buy screen!
await page.evaluate(() => window.__gameTest.loseRound());
await page.waitForFunction(() => document.body.dataset.mode === "buy", null, { timeout: 20000 });
const buyScreenState = await page.evaluate(() => ({
  mode: document.body.dataset.mode,
  round: window.__gameDebug().round,
  credits: window.__gameDebug().credits,
  rifleBadge: document.querySelector('[data-buy="rifle"] footer b')?.textContent,
  rifleDisabled: document.querySelector('[data-buy="rifle"]')?.disabled,
}));
results.round2SkippedAndEconomy = buyScreenState;

// 1h) Buy Armor ($650) on buy screen -> armor becomes 50, credits drop from 1400 to 750 ->
//     click #next-round-btn -> resetPlayerState() WIPES armor back to 0!
await page.click('[data-buy="armor"]');
const armorAfterBuy = await page.evaluate(() => window.__gameDebug().armor);
const creditsAfterBuy = await page.evaluate(() => window.__gameDebug().credits);
await page.click("#next-round-btn");
await page.waitForTimeout(100);
const afterNextRound = await page.evaluate(() => ({
  armor: window.__gameDebug().armor,
  credits: window.__gameDebug().credits,
  enemiesAlive: window.__gameDebug().enemies,
}));
// Kill Round-3 bots (7 bots * $150 = $1050): expected credits = 750 + 1050 = $1800,
// ACTUAL credits = 1400 + 1050 = $2450 because EconomyManager never deducted the $650 armor purchase!
await page.evaluate(() => window.__gameTest.winRound());
const creditsAfterKillRefund = await page.evaluate(() => window.__gameDebug().credits);
results.armorWipedAndPurchaseRefunded = {
  armorAfterBuy,
  creditsAfterBuy,
  armorAfterStartingRound: afterNextRound.armor,
  expectedCreditsAfter7Kills: creditsAfterBuy + afterNextRound.enemiesAlive * 150,
  actualCreditsAfter7Kills: creditsAfterKillRefund,
  refundedSpentCredits: creditsAfterKillRefund - (creditsAfterBuy + afterNextRound.enemiesAlive * 150),
};

// --- Scenario 2: Subpath deployment "/subpath/" ---
requests404.length = 0;
const pageSub = await browser.newPage();
await pageSub.goto(`http://127.0.0.1:${port}/subpath/`, { waitUntil: "networkidle" });
await pageSub.waitForTimeout(800);
results.subpathWasm404 = requests404.includes("/rapier_wasm3d_bg.wasm");

console.log("BROWSER_AUDIT_RESULTS=" + JSON.stringify(results, null, 2));
await browser.close();
server.close();
