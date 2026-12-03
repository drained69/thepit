export const SIZE = 6;
export const DEAD = 31;
export const MAX_TURNS = 30;
export const BUDGET = 12;
export const MAX_STAKE = 50;
export const SCOUT_PRICE = 5;
export const VICTORY_MULTIPLIER = 3;
export const UNKNOWN = 255;
export const DIFFICULTY = ["Easy", "Normal", "Hard"] as const;
export type Difficulty = 0 | 1 | 2;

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
  /** Your stake in embers (null if you did not stake). */
  stake: number | null;
  /** Scouted strength per foe, with the turn it was bought (null = never scouted / unknown). */
  intel: ({ s: number; turn: number } | null)[];
};

/** Your Embers (ERC-7984) wallet, decrypted for you only. */
export type Wallet = { balance: number; claimed: boolean };

export type Outcome = "Victory" | "Defeat" | "Survived" | "Draw";

/** The House's secrets, only available once the game is over. */
export type Reveal = {
  outcome: Outcome;
  foes: Army[];
  foeHq: Cell[];
  aggression: number[];
  proof?: string;
  /** Embers paid back to you (stake x multiplier), if you staked. */
  payout?: number;
  /** Duels: how it ended. */
  reason?: "throne" | "turns" | "forfeit";
};

/** Your latest game as public data shows it on page load (no wallet prompt, nothing private decrypted). */
export type Restored =
  | { kind: "ended"; snap: Snapshot; reveal: Reveal }
  | { kind: "playing"; id: number; turn: number }
  | null;

export type Progress = (msg: string) => void;

/** A fastest-victory record (on-chain). */
export type HallRecord = { player: string; turns: number; difficulty: Difficulty; gameId: number };
export type Stats = { finished: number; victories: number; defeats: number; survived: number; best: number | null };
export type Hall = { records: HallRecord[]; mine: Stats; me: string };

export interface Backend {
  readonly label: string;
  /** chain: solo on Sepolia · duel: player vs player on Sepolia */
  readonly kind: "chain" | "duel";
  /** The wallet account this tab plays as, once connected. */
  readonly user?: string;
  /** The game or duel id this tab shows (0 before one starts). */
  readonly current: number;
  start(hq: Cell, s0: number, s1: number, difficulty: Difficulty, progress: Progress): Promise<Snapshot>;
  hall(progress: Progress): Promise<Hall>;
  play(o0: Order, o1: Order, progress: Progress): Promise<Snapshot>;
  finish(progress: Progress): Promise<Reveal>;
  wallet(progress: Progress): Promise<Wallet>;
  claim(progress: Progress): Promise<Wallet>;
  /** Stake embers before your first turn. */
  stake(amount: number, progress: Progress): Promise<Snapshot>;
  /** Pay SCOUT_PRICE to learn a visible foe's strength. */
  scout(foe: number, progress: Progress): Promise<Snapshot>;
}

export function payoutFor(outcome: Outcome, stake: number | null): number {
  if (!stake) return 0;
  return outcome === "Victory" ? stake * VICTORY_MULTIPLIER : outcome === "Survived" ? stake : 0;
}

export function isOver(s: Snapshot): Outcome | null {
  if (s.lost) return "Defeat";
  if (s.down[0] && s.down[1]) return "Victory";
  if (s.turn >= MAX_TURNS) return "Survived";
  return null;
}
