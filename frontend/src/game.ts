// The game flow: start or resume, seal orders, scout, finish and prove the result. Each step goes through the
// active backend (solo or duel) and then redraws.
import type { DuelBackend } from "./duel";
import { friendlyError } from "./env";
import { hooks, render } from "./render";
import { ARMY, ORDER_LABEL, WARLORD, alive, cellName, isDuel, state } from "./state";
import { BUDGET, MAX_STAKE, MAX_TURNS, isOver, type Backend, type Order, type Reveal, type Snapshot } from "./types";
import { $, busy, log } from "./ui";

export async function loadHall() {
  if (!state.backend) return;
  try {
    state.hall = await state.backend.hall(busy);
  } catch (e) {
    console.error(e);
  }
  busy(null);
}

export function chronicle(prev: Snapshot, next: Snapshot, orders: Order[]) {
  next.mine.forEach((m, i) => {
    const p = prev.mine[i];
    if (!alive(p)) return;
    if (!alive(m)) log(`Turn ${next.turn}: Army ${ARMY[i]} fell in battle.`, "bad");
    else if (m.s < p.s)
      log(`Turn ${next.turn}: Army ${ARMY[i]} won a fight at ${cellName(m)} (strength ${p.s} → ${m.s}).`, "good");
    else if (orders[i] && m.r === p.r && m.c === p.c)
      log(`Turn ${next.turn}: Army ${ARMY[i]} could not move ${ORDER_LABEL[orders[i]]}.`);
  });
  const seen = next.view.filter(alive);
  if (seen.length) log(`Turn ${next.turn}: shadows at ${seen.map(cellName).join(", ")}.`, "gold");
  [0, 1].forEach((w) => {
    if (next.down[w] && !prev.down[w])
      log(`Turn ${next.turn}: the ${WARLORD[w]} throne falls! Its armies collapse.`, "good");
  });
  if (next.lost && !prev.lost) log(`Turn ${next.turn}: your throne has fallen.`, "bad");
}

function enterOver() {
  const s = state.snap!;
  const outcome = isOver(s)!;
  state.phase = "over";
  const duel = isDuel();
  $("overTitle").textContent =
    outcome === "Victory" ? "Victory" : outcome === "Defeat" ? "Defeat" : duel ? "Draw" : "You survived";
  $("overText").textContent =
    outcome === "Victory"
      ? duel
        ? "Your rival's throne is yours."
        : "Both warlord thrones are yours."
      : outcome === "Defeat"
        ? duel
          ? "Your rival took your throne or broke both armies (or you fell together: the proof will tell)."
          : s.mine.some(alive)
            ? "A warlord army reached your throne."
            : "Both your armies fell."
        : duel
          ? `${MAX_TURNS} turns and both thrones still stand.`
          : `You held out for ${MAX_TURNS} turns.`;
  log(`The game is over: ${outcome}.`, outcome === "Victory" ? "good" : outcome === "Defeat" ? "bad" : "gold");
}

export async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    console.error(e);
    log(friendlyError(e), "bad");
    return undefined;
  } finally {
    busy(null);
  }
}

export async function begin(backend: Backend, connect?: () => Promise<Snapshot | null>) {
  if (state.phase !== "setup" || state.backend) return; // already starting or playing
  (document.activeElement as HTMLElement | null)?.blur();
  state.backend = backend;
  render();
  const snap = await run(async () => {
    const resumed = connect ? await connect() : null;
    if (resumed) {
      log(`Resumed your game at turn ${resumed.turn}.`, "gold");
      return resumed;
    }
    const fresh = await backend.start(state.hq, state.split, BUDGET - state.split, state.difficulty, busy);
    log(`You descend. Throne hidden at ${cellName(fresh.hq)}; armies of ${fresh.mine[0].s} and ${fresh.mine[1].s}.`);
    const amount = Math.max(0, Math.min(MAX_STAKE, Math.floor(Number($<HTMLInputElement>("stakeInput").value) || 0)));
    if (amount === 0) return fresh;
    // The game already exists on-chain: a failed or rejected stake must not lose it.
    try {
      const staked = await backend.stake(amount, busy);
      log(
        staked.stake
          ? `You sealed a stake of ${staked.stake} embers. Only you can see the amount.`
          : "Stake failed: not enough embers, so 0 was moved (ERC-7984 never reveals why). Claim the faucet first.",
        staked.stake ? "gold" : "bad",
      );
      return staked;
    } catch (e) {
      console.error(e);
      log("Stake skipped (transaction rejected or failed). You are playing without a stake.", "bad");
      return fresh;
    }
  });
  if (!snap) {
    state.backend = null;
    render();
    return;
  }
  state.snap = snap;
  state.orders = [0, 0];
  state.selected = 0;
  state.phase = "playing";
  if (isDuel() && (backend as DuelBackend).ended) {
    // Reopened a duel that already ended (e.g. from its invite link): show the proven result.
    log(`Duel #${(backend as DuelBackend).duel!.id} has already ended on-chain.`, "gold");
    state.phase = "over";
    render();
    await finish();
    return;
  }
  state.ghosts = [null, null, null, null];
  await refreshWallet();
  await loadHall();
  if (isOver(snap)) enterOver();
  render();
}

let sealing = false;

export async function seal() {
  if (sealing || state.phase !== "playing" || !state.backend || !state.snap) return;
  sealing = true;
  try {
    await sealOnce();
  } finally {
    sealing = false;
  }
}

async function sealOnce() {
  const orders = [...state.orders] as Order[];
  const prev = state.snap!;
  const next = await run(() => state.backend!.play(orders[0], orders[1], busy));
  if (!next) return;
  state.snap = next;
  state.orders = [0, 0];
  next.view.forEach((v, i) => {
    if (alive(v)) state.ghosts[i] = { ...v, turn: next.turn };
  });
  chronicle(prev, next, orders);
  if (isDuel() && (state.backend as DuelBackend).ended) {
    // The duel ended on-chain while you waited (e.g. your rival claimed a timeout): show the proven result.
    log("The duel has ended on-chain.", "gold");
    state.phase = "over";
    await finish();
    return;
  }
  if (isOver(next)) enterOver();
  render();
}

export async function refreshWallet() {
  if (!state.backend) return;
  const w = await run(() => state.backend!.wallet(busy));
  if (w) state.wallet = w;
}

async function scout(foe: number) {
  if (!state.backend || !state.snap) return;
  const next = await run(() => state.backend!.scout(foe, busy));
  if (!next) return;
  state.snap = next;
  const fresh = next.intel[foe];
  const intel = fresh && fresh.turn === next.turn ? fresh : null;
  log(
    intel
      ? `Scouts report: the ${WARLORD[foe >> 1]} army is strength ${intel.s}${intel.s === 0 ? " (a decoy!)" : ""}.`
      : "The scouts found nothing (out of sight, or not enough embers).",
    intel ? "gold" : "bad",
  );
  await refreshWallet();
  render();
}

async function claimForfeit() {
  const b = state.backend as DuelBackend;
  const ok = await run(async () => {
    await b.claimTimeout(busy);
    return true;
  });
  if (!ok) return;
  log("Timeout claimed on-chain.", "good");
  state.phase = "over";
  await finish();
}

export async function finish() {
  const rv = await run(() => state.backend!.finish(busy));
  if (!rv) return;
  presentReveal(rv);
  await loadHall();
  if (rv.payout !== undefined)
    log(`Stake settled: ${rv.payout} embers paid back to you.`, rv.payout > 0 ? "good" : "bad");
  await refreshWallet();
  render();
}

/**
 * Page load: your latest game had already ended, so show its whole map and proven result (public data, no
 * wallet prompt) instead of the setup screen.
 */
export async function showEnded(backend: Backend, snap: Snapshot, rv: Reveal) {
  state.backend = backend;
  state.snap = snap;
  state.orders = [0, 0];
  log(
    isDuel()
      ? `Duel #${backend.current} is over. The fog has lifted: this is the whole map.`
      : `Your last game ended on turn ${snap.turn}. The fog has lifted: this is the whole map.`,
    "gold",
  );
  presentReveal(rv);
  await loadHall();
  render();
}

/** The over panel and chronicle for a proven outcome, with the House's (or rival's) secrets revealed. */
function presentReveal(rv: Reveal) {
  state.reveal = rv;
  state.phase = "revealed";
  // The proven on-chain outcome is authoritative (forfeits, simultaneous falls, draws).
  $("overTitle").textContent = rv.outcome === "Survived" ? "You survived" : rv.outcome;
  if (isDuel())
    $("overText").textContent =
      rv.reason === "forfeit"
        ? rv.outcome === "Victory"
          ? "Proven on-chain: your rival missed the turn deadline, so the duel is yours."
          : rv.outcome === "Defeat"
            ? "Proven on-chain: you missed the turn deadline, so your rival won by forfeit."
            : "Proven on-chain: neither of you sealed in time, a draw. Wagers were refunded."
        : rv.outcome === "Victory"
          ? "Proven on-chain: the duel is yours."
          : rv.outcome === "Defeat"
            ? "Proven on-chain: your rival won."
            : "Proven on-chain: a draw. Wagers were refunded.";
  else
    $("overText").textContent =
      rv.outcome === "Victory"
        ? "Proven on-chain: both warlord thrones are yours."
        : rv.outcome === "Defeat"
          ? "Proven on-chain: the House won this one."
          : `Proven on-chain: you held out for ${MAX_TURNS} turns.`;
  if (isDuel()) {
    log(`Final result: ${rv.outcome}. Your rival's throne was at ${cellName(rv.foeHq[0])}.`, "gold");
    const decoys = rv.foes.filter((f) => f.s === 0 && alive(f)).length;
    if (decoys)
      log(`${decoys} of your rival's surviving armies ${decoys > 1 ? "were decoys" : "was a decoy"}.`, "gold");
  } else {
    // The warlord's attacker steps toward your throne on (temper + 1) turns in 4 (ThePit._moveFoe).
    const temper = (a: number) =>
      a >= 3 ? "hunted your throne every turn" : `hunted your throne ${a + 1} turn${a ? "s" : ""} in 4`;
    rv.foeHq.forEach((h, w) =>
      log(`The ${WARLORD[w]} throne was at ${cellName(h)}; that warlord ${temper(rv.aggression[w])}.`, "gold"),
    );
    const decoys = rv.foes.filter((f) => f.s === 0 && alive(f)).length;
    if (decoys) log(`${decoys} of the surviving House armies ${decoys > 1 ? "were decoys" : "was a decoy"}.`, "gold");
  }
  if (rv.proof) log("Outcome proven on-chain with a Zama KMS signature.", "good");
}

/** Back to the setup screen for a new game. */
export function startOver() {
  Object.assign(state, {
    phase: "setup",
    backend: null,
    snap: null,
    reveal: null,
    wallet: null,
    ghosts: [null, null, null, null],
    orders: [0, 0],
    selected: 0,
  });
  $("log").innerHTML = "";
  render();
}

hooks.scout = scout;
hooks.claimForfeit = claimForfeit;
