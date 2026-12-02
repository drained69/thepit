// The page's game state and the pure helpers that read it.
import { INVITE } from "./config";
import type { DuelBackend } from "./duel";
import {
  SIZE,
  type Backend,
  type Cell,
  type Difficulty,
  type Hall,
  type Order,
  type Reveal,
  type Snapshot,
  type Wallet,
} from "./types";

export const ARMY = ["A", "B"];
export const WARLORD = ["West", "East"];
export const ORDER_LABEL: Record<Order, string> = { 0: "hold", 1: "north", 2: "south", 3: "west", 4: "east" };
export const ARROW: Record<Order, string> = { 0: "", 1: "▲", 2: "▼", 3: "◀", 4: "▶" };
export const ARROW_CLASS: Record<Order, string> = { 0: "", 1: "n", 2: "s", 3: "w", 4: "e" };

export type Phase = "setup" | "playing" | "over" | "revealed" | "watching";

export const state = {
  phase: "setup" as Phase,
  backend: null as Backend | null,
  hq: (INVITE ? { r: 0, c: 2 } : { r: 5, c: 2 }) as Cell,
  split: 6,
  snap: null as Snapshot | null,
  orders: [0, 0] as Order[],
  selected: 0,
  reveal: null as Reveal | null,
  wallet: null as Wallet | null,
  difficulty: 1 as Difficulty,
  /** Where each foe was last seen, for the fading "last seen" marks. */
  ghosts: [null, null, null, null] as Ghost[],
  hall: null as Hall | null,
};

export type Ghost = (Cell & { turn: number }) | null;
/** How many turns a "last seen" mark lingers. */
export const GHOST_TURNS = 3;

export const isChain = () => state.backend?.kind === "chain" || state.backend?.kind === "duel";
export const isDuel = () => state.backend?.kind === "duel";
export const isSolo = () => state.backend?.kind === "chain";
export const foeName = (i: number) => (isDuel() ? "Rival" : WARLORD[i >> 1]);

export const cellName = (p: Cell) => `${"ABCDEF"[p.c]}${p.r + 1}`;
export const alive = (p: Cell) => p.r < SIZE;
/**
 * Dashed cells: where the enemy throne can be. Solo: the warlords' zones (top three rows, West left, East right).
 * Duel: the rival's half, which depends on your side (the joiner's rival holds the bottom half).
 */
export function inZone(r: number): boolean {
  const side = isDuel() ? (state.backend as DuelBackend).duel?.side : INVITE ? 1 : undefined;
  return side === 1 ? r >= 3 : r <= 2;
}
export const near = (a: Cell, b: Cell) => Math.abs(a.r - b.r) <= 1 && Math.abs(a.c - b.c) <= 1;
