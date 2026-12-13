/** Screens the game can be on (mirrors the Mode union in boot.ts). */
export type GameMode = "title" | "playing" | "paused" | "buy" | "victory" | "gameover" | "roundSummary";

/** Screens on which a solo game is frozen: physics and round timers stand still. */
const FROZEN_SOLO_MODES: ReadonlySet<GameMode> = new Set<GameMode>(["title", "paused", "victory", "gameover"]);

/**
 * Whether physics and the round clock should advance this frame.
 * Multiplayer always advances, because the server owns the clock and cannot be paused by one player.
 */
export function shouldAdvanceSimulation(mode: GameMode, networkMode: boolean): boolean {
  return networkMode || !FROZEN_SOLO_MODES.has(mode);
}
