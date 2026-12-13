import { describe, expect, it } from "vitest";
import { shouldAdvanceSimulation } from "./simulation";
import { RoundManager } from "./round";

describe("pausing freezes a solo game (BUG-023)", () => {
  it("freezes on the title, pause and end screens in solo play", () => {
    for (const mode of ["title", "paused", "victory", "gameover"] as const) {
      expect(shouldAdvanceSimulation(mode, false)).toBe(false);
    }
    for (const mode of ["playing", "buy", "roundSummary"] as const) {
      expect(shouldAdvanceSimulation(mode, false)).toBe(true);
    }
  });

  it("keeps running in multiplayer, where the server owns the clock", () => {
    expect(shouldAdvanceSimulation("paused", true)).toBe(true);
  });

  it("the round clock does not move while paused", () => {
    const round = new RoundManager();
    round.startMatch();
    const buyBefore = round.buyTimeLeft;
    for (let i = 0; i < 25 * 60; i++) {
      if (shouldAdvanceSimulation("paused", false)) round.update(1 / 60);
    }
    // 25 s paused in the buy phase: the timer has not moved, so the round never auto-starts.
    expect(round.buyTimeLeft).toBe(buyBefore);
    expect(round.stateName).toBe("buy");
  });
});
