/**
 * AUDIT REPRO — pure-logic defects (no network, no DOM).
 * Each test ASSERTS THE BUGGY BEHAVIOUR so a passing test == bug reproduced.
 * When a bug is fixed, the corresponding test is expected to FAIL (flip it into a regression test).
 */
import { describe, it, expect } from "vitest";
import { RoundManager } from "../../../src/game/systems/round";
import { calculateDamage } from "../../../src/game/systems/damage";
import { WEAPONS, GAME } from "../../../src/game/config";
import { WeaponSystem } from "../../../src/game/systems/weapons";

describe("BUG-RND-1: natural buy-timer expiry makes the freeze phase last a full round (75s), not 3s", () => {
  it("freeze lasts roundTime when buy timer expires on its own", () => {
    const rm = new RoundManager({ maxRounds: 3, winScore: 3 });
    rm.startMatch();
    rm.update(20.01); // buy (20s) expires naturally
    expect(rm.stateName).toBe("freeze");
    expect(rm.roundTimeLeft).toBe(75); // should be FREEZE_SECONDS = 3
    rm.update(3.5);
    expect(rm.stateName).toBe("freeze"); // still frozen after 3.5s
    rm.update(72);
    expect(rm.stateName).toBe("active"); // only after ~75s
  });
});

describe("BUG-RND-2: round 2 is skipped (sideSwitch -> nextRound increments round again)", () => {
  it("round number jumps 1 -> 3", () => {
    const seen: string[] = [];
    const rm = new RoundManager({ maxRounds: 3, winScore: 3 }, (s) => seen.push(s));
    rm.startMatch();
    rm.startRound();
    rm.update(3.01); // freeze -> active
    expect(rm.stateName).toBe("active");
    expect(rm.roundNumber).toBe(1);
    rm.endRound("attackers", "elimination");
    rm.update(8.01); // ending -> nextRound -> round=2 -> sideSwitch
    expect(rm.stateName).toBe("sideSwitch");
    rm.update(8.01); // sideSwitch -> nextRound -> round=3 -> buy
    expect(rm.stateName).toBe("buy");
    expect(rm.roundNumber).toBe(3); // round 2 was never playable
  });
});

describe("BUG-RND-3: boot's winScore formula requires winning ALL 3 rounds", () => {
  it("Math.ceil(3/2)+1 === 3, so 2 wins out of 3 never produce a winner", () => {
    const winScore = Math.ceil(GAME.MAX_ROUNDS / 2) + 1; // exact expression from boot.ts:155
    expect(winScore).toBe(3);
    const rm = new RoundManager({ maxRounds: GAME.MAX_ROUNDS, winScore });
    rm.startMatch();
    rm.endRound("attackers", "x");
    // manually simulate a second win
    (rm as any).roundEnded = false;
    rm.endRound("attackers", "x");
    expect(rm.scores.attackers).toBe(2);
    expect(rm.winner).toBeNull(); // majority (2/3) is not a win
  });
});

describe("BUG-RND-4: startMatch fires onChange('buy') synchronously; restarting during 'buy' fires nothing", () => {
  it("callback ordering lets boot.beginMatch() override the buy screen with setMode('playing')", () => {
    const calls: string[] = [];
    const rm = new RoundManager({}, (s) => calls.push(s));
    rm.startMatch();
    expect(calls).toEqual(["buy"]); // fired inside startMatch, BEFORE beginMatch's final setMode("playing")
    rm.startMatch(); // restart while already in buy
    expect(calls).toEqual(["buy"]); // no second notification -> buy screen never re-opened
  });
});

describe("BUG-DMG-1: server-style damage application never accumulates (health reset from 100)", () => {
  it("12 pistol torso hits applied the way server/index.ts:597-599 does never kill", () => {
    let health = 100, armor = 0, killed = false;
    for (let i = 0; i < 12; i++) {
      const r = calculateDamage(WEAPONS.pistol.damage, "torso", armor, false);
      armor = r.remainingArmor;
      health = r.remainingHealth; // server: hitTarget.health = result.remainingHealth
      killed = killed || r.killed;
    }
    expect(health).toBe(64);
    expect(killed).toBe(false);
  });

  it("only weapons whose single hit is >=100 can ever kill (rifle cannot)", () => {
    const killers = (Object.keys(WEAPONS) as (keyof typeof WEAPONS)[])
      .filter((w) => calculateDamage(WEAPONS[w].damage, "torso", 0, false).killed);
    expect(killers).toEqual(["sniper"]);
  });
});

describe("BUG-DMG-2: headshot damage is double-multiplied (headDamage AND head multiplier 2.0)", () => {
  it("pistol headshot computes 220 instead of headDamage=110", () => {
    const r = calculateDamage(WEAPONS.pistol.headDamage, "head", 0, false); // server/index.ts:596-597
    expect(r.damage).toBe(220);
  });
});

describe("BUG-NET-MOVE: client and server movement math disagree", () => {
  // client: boot.ts:893-898 ; server: server/index.ts:519-529
  const client = (mx: number, mz: number, yaw: number) => {
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
    return { x: rx * mx + fx * mz, z: rz * mx + fz * mz };
  };
  const server = (mx: number, mz: number, yaw: number) => {
    const speed = Math.abs(mx) + Math.abs(mz);
    const dist = 1 * speed; // unit dt*speed factor
    return { x: Math.sin(yaw) * mx * dist, z: Math.cos(yaw) * mz * dist };
  };
  it("forward (W) at yaw=0: client moves -Z, server moves +Z (opposite)", () => {
    expect(client(0, 1, 0).z).toBeLessThan(0);
    expect(server(0, 1, 0).z).toBeGreaterThan(0);
  });
  it("strafe right (D) at yaw=0: client moves +X, server does not move at all", () => {
    expect(client(1, 0, 0).x).toBeGreaterThan(0);
    expect(server(1, 0, 0).x).toBeCloseTo(0);
    expect(server(1, 0, 0).z).toBeCloseTo(0);
  });
  it("fire direction on the server uses the CLIENT convention (-sin,-cos) — contradicts server movement", () => {
    const yaw = 0;
    const fireDir = { x: -Math.sin(yaw), z: -Math.cos(yaw) }; // server/index.ts:573
    expect(Math.sign(fireDir.z)).not.toBe(Math.sign(server(0, 1, yaw).z));
  });
});

describe("BUG-SRV-HEADSHOT: server headshot test can never be true on level ground", () => {
  it("toTarget.y = (y+0.8) - (y+1.62) < 0 for any two players at the same height", () => {
    for (const y of [0, 1.68, 5]) {
      const origin = y + 1.62, targetY = y + 0.8;
      expect(targetY - origin > 0).toBe(false);
    }
  });
});

describe("BUG-ECON-UI: starting credits cannot buy anything advertised except armor", () => {
  it("rifle (marked 'owned' in Home.tsx) is not owned and costs more than start credits; sniper label $1,200 vs config", () => {
    const ws = new WeaponSystem();
    expect(ws.getWeapon("rifle").owned).toBe(false);
    expect(WEAPONS.rifle.cost).toBeGreaterThan(GAME.START_CREDITS);
    expect(WEAPONS.sniper.cost).toBe(2400); // Home.tsx static label says $1,200
    expect(ws.purchaseWeapon("rifle", WEAPONS.rifle.cost, GAME.START_CREDITS).success).toBe(false);
  });
});
