export const SIZE = 6;
export const DEAD = 31;
export const MAX_TURNS = 30;
export const BUDGET = 12;

/** 0 hold, 1 north, 2 south, 3 west, 4 east (same encoding as the contract). */
export type Order = 0 | 1 | 2 | 3 | 4;
export type Cell = { r: number; c: number };
export type Army = Cell & { s: number };

/** Everything the player is allowed to know after a turn. */
export type Snapshot = {
  turn: number;
  mine: Army[];
  hq: Cell;
  /** One entry per foe; DEAD/DEAD means "not seen". */
  view: Cell[];
  lost: boolean;
  down: [boolean, boolean];
};

export type Outcome = "Victory" | "Defeat" | "Survived";

/** The House's secrets, only available once the game is over. */
export type Reveal = {
  outcome: Outcome;
  foes: Army[];
  foeHq: Cell[];
  aggression: number[];
  proof?: string;
};

export type Progress = (msg: string) => void;

export interface Backend {
  readonly label: string;
  start(hq: Cell, s0: number, s1: number, progress: Progress): Promise<Snapshot>;
  play(o0: Order, o1: Order, progress: Progress): Promise<Snapshot>;
  finish(progress: Progress): Promise<Reveal>;
}

export function isOver(s: Snapshot): Outcome | null {
  if (s.lost) return "Defeat";
  if (s.down[0] && s.down[1]) return "Victory";
  if (s.turn >= MAX_TURNS) return "Survived";
  return null;
}
