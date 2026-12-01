// The Sepolia and duel clients (with ethers and the Zama SDK) load only when a wallet button is used.
import type { SepoliaBackend } from "./chain";
import type { DuelBackend } from "./duel";
import { chainAvailable, friendlyError, onPhone } from "./env";
import { LOCAL } from "./fhe";
import { startHero } from "./hero";
import {
  BUDGET,
  DIFFICULTY,
  MAX_STAKE,
  MAX_TURNS,
  SCOUT_PRICE,
  SIZE,
  type Backend,
  type Cell,
  type Difficulty,
  type Hall,
  type Order,
  type Reveal,
  type Snapshot,
  type Wallet,
  isOver,
} from "./types";

/** The live Sepolia deployment, used unless a build or the URL names other contracts. */
const SEPOLIA = {
  pit: "0xA3a7A1b757ED3c9a591AC192dAF4463cf92E5E31",
  duel: "0x39c2E98423fd961B13950967c425927bA0ea120f",
  embers: "0x2dE0149476A9fA51DdE98751189833f813d3600A",
};
// `||`, not `??`: an unset CI variable arrives as an empty string.
const PIT_ADDRESS: string | undefined =
  new URLSearchParams(location.search).get("pit") ||
  (import.meta.env.VITE_PIT_ADDRESS as string | undefined) ||
  (LOCAL ? undefined : SEPOLIA.pit);

const params = new URLSearchParams(location.search);
/** The duel arena contract (ThePitDuel). */
const ARENA_ADDRESS: string | undefined =
  params.get("arena") ||
  (import.meta.env.VITE_DUEL_ADDRESS as string | undefined) ||
  (LOCAL ? undefined : SEPOLIA.duel);
/** Set when the page was opened from a duel invite link (?duel=ID). */
const INVITE: number | undefined = Number(params.get("duel")) || undefined;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const ARMY = ["A", "B"];
const WARLORD = ["West", "East"];
const ORDER_LABEL: Record<Order, string> = { 0: "hold", 1: "north", 2: "south", 3: "west", 4: "east" };
const ARROW: Record<Order, string> = { 0: "", 1: "▲", 2: "▼", 3: "◀", 4: "▶" };
const ARROW_CLASS: Record<Order, string> = { 0: "", 1: "n", 2: "s", 3: "w", 4: "e" };

type Phase = "setup" | "playing" | "over" | "revealed" | "watching";

const state = {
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

type Ghost = (Cell & { turn: number }) | null;
/** How many turns a "last seen" mark lingers. */
const GHOST_TURNS = 3;

const isChain = () => state.backend?.kind === "chain" || state.backend?.kind === "duel";
const isDuel = () => state.backend?.kind === "duel";
const isSolo = () => state.backend?.kind === "chain";
const foeName = (i: number) => (isDuel() ? "Rival" : WARLORD[i >> 1]);

const cellName = (p: Cell) => `${"ABCDEF"[p.c]}${p.r + 1}`;
const alive = (p: Cell) => p.r < SIZE;
/**
 * Dashed cells: where the enemy throne can be. Solo: the warlords' zones (top three rows, West left, East right).
 * Duel: the rival's half, which depends on your side (the joiner's rival holds the bottom half).
 */
function inZone(r: number): boolean {
  const side = isDuel() ? (state.backend as DuelBackend).duel?.side : INVITE ? 1 : undefined;
  return side === 1 ? r >= 3 : r <= 2;
}
const near = (a: Cell, b: Cell) => Math.abs(a.r - b.r) <= 1 && Math.abs(a.c - b.c) <= 1;

function log(text: string, kind: "" | "good" | "bad" | "gold" = "") {
  const li = document.createElement("li");
  li.textContent = text;
  if (kind) li.className = kind;
  const list = $("log");
  list.append(li);
  list.scrollTop = list.scrollHeight;
}

function busy(msg: string | null) {
  $("busy").classList.toggle("hidden", msg === null);
  if (msg) $("busyText").textContent = msg;
}

// -------------------------------------------------------------------------------------------------
// Board
// -------------------------------------------------------------------------------------------------

function unit(label: string, cls: string, title: string) {
  const el = document.createElement("span");
  el.className = `unit ${cls}`;
  el.title = title;
  el.innerHTML = label;
  return el;
}

function renderBoard() {
  const board = $("board");
  board.innerHTML = "";
  const s = state.snap;
  const rv = state.reveal;

  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "cell";
      cell.setAttribute("aria-label", cellName({ r, c }));
      const stack = document.createElement("div");
      stack.className = "stack";
      cell.append(stack);
      const here = (p: Cell) => p.r === r && p.c === c;

      if (inZone(r)) cell.classList.add("zone");

      if (state.phase === "setup") {
        if (INVITE ? r <= 2 : r >= 3) {
          cell.classList.add("pickable", "lit");
          cell.onclick = () => {
            state.hq = { r, c };
            render();
          };
        } else cell.classList.add("dim");
        if (here(state.hq)) stack.append(throne("mine", "Your throne"));
      } else if (s) {
        const lit = rv !== null || s.mine.some((m) => alive(m) && near(m, { r, c }));
        if (lit) cell.classList.add("lit");
        if (here(s.hq)) stack.append(throne(s.lost ? "mine fallen" : "mine", "Your throne"));
        if (rv) {
          rv.foeHq.forEach((h, w) => {
            if (here(h))
              stack.append(
                throne(`foe${s.down[w] ? " fallen" : ""}`, isDuel() ? "Rival throne" : `${WARLORD[w]} throne`),
              );
          });
          rv.foes.forEach((f, i) => {
            if (here(f)) stack.append(unit(`${f.s}`, "foe revealed", `${foeName(i)} army, strength ${f.s}`));
          });
        } else {
          state.ghosts.forEach((g, i) => {
            if (!g || !here(g) || alive(s.view[i])) return;
            const age = s.turn - g.turn;
            if (age < 1 || age > GHOST_TURNS) return;
            stack.append(
              unit("?", "foe ghost", `Last seen here ${age} turn${age > 1 ? "s" : ""} ago (${foeName(i)} army).`),
            );
          });
          s.view.forEach((v, i) => {
            if (!alive(v) || !here(v)) return;
            const intel = s.intel[i];
            stack.append(
              intel
                ? unit(
                    `${intel.s}`,
                    "foe intel",
                    `${foeName(i)} army. Scouted on turn ${intel.turn}: strength ${intel.s}.`,
                  )
                : unit("?", "foe", `A ${foeName(i)} army. Strength unknown: scout it for ${SCOUT_PRICE} embers.`),
            );
          });
        }
        s.mine.forEach((m, i) => {
          if (!alive(m) || !here(m)) return;
          const sel = state.phase === "playing" && state.selected === i ? " sel" : "";
          const u = unit(`${ARMY[i]}<small>${m.s}</small>`, `mine${sel}`, `Army ${ARMY[i]}, strength ${m.s}`);
          u.style.cursor = "pointer";
          u.onclick = () => select(i);
          stack.append(u);
          if (state.phase === "watching") return;
          const o = state.orders[i];
          if (state.phase === "playing" && o) {
            const a = document.createElement("span");
            a.className = `arrow ${ARROW_CLASS[o]}`;
            a.textContent = ARROW[o];
            cell.append(a);
          }
        });
      }
      // Only cells you can act on are tab stops, so the keyboard reaches the orders without crossing the board.
      if (!cell.onclick) cell.tabIndex = -1;
      board.append(cell);
    }
  }
}

function throne(cls: string, title: string) {
  const el = document.createElement("span");
  el.className = `throne ${cls}`;
  el.title = title;
  el.textContent = cls.startsWith("foe") ? "♜" : "♛";
  return el;
}

// -------------------------------------------------------------------------------------------------
// Panels
// -------------------------------------------------------------------------------------------------

function renderOrders() {
  const box = $("armyOrders");
  box.innerHTML = "";
  const s = state.snap!;
  s.mine.forEach((m, i) => {
    const row = document.createElement("div");
    row.className = `army-row${state.selected === i ? " sel" : ""}`;
    const who = document.createElement("div");
    who.className = "who";
    who.innerHTML = `Army ${ARMY[i]}<small>${alive(m) ? `${cellName(m)} · str ${m.s}${m.s === 0 ? " (decoy)" : ""}` : "fallen"}</small>`;
    who.onclick = () => select(i);
    const pad = document.createElement("div");
    pad.className = "dpad";
    ([0, 1, 2, 3, 4] as Order[]).forEach((o) => {
      const b = document.createElement("button");
      b.className = `btn${state.orders[i] === o ? " on" : ""}`;
      b.textContent = o === 0 ? "·" : ARROW[o];
      b.title = ORDER_LABEL[o];
      b.disabled = !alive(m);
      b.onclick = () => setOrder(i, o);
      pad.append(b);
    });
    row.append(who, pad);
    box.append(row);
  });
}

function renderScout() {
  const box = $("scoutBox");
  box.innerHTML = "";
  const s = state.snap!;
  const balance = state.wallet?.balance ?? 0;
  s.view.forEach((v, i) => {
    if (!alive(v)) return;
    const row = document.createElement("div");
    row.className = "scout-row";
    const intel = s.intel[i];
    const label = document.createElement("span");
    label.textContent = `${foeName(i)} army at ${cellName(v)}${intel ? ` · str ${intel.s} (turn ${intel.turn})` : ""}`;
    const b = document.createElement("button");
    b.className = "btn";
    b.textContent = intel?.turn === s.turn ? "Scouted" : `Scout · ${SCOUT_PRICE} embers`;
    b.disabled = balance < SCOUT_PRICE || intel?.turn === s.turn;
    b.title = balance < SCOUT_PRICE ? "Not enough embers" : "Pay to learn its true strength (encrypted payment)";
    b.onclick = () => scout(i);
    row.append(label, b);
    box.append(row);
  });
}

function renderHall() {
  const h = state.hall;
  const list = $("hall");
  list.innerHTML = "";
  $("hallScope").textContent = isDuel() ? "on-chain · duels" : "on-chain";
  list.dataset.state = !h ? "loading" : isDuel() ? "duel" : "solo";
  if (!h) {
    $("myStats").textContent = "Loads when you connect a wallet. Fastest victories, hardest first.";
    return;
  }
  if (isDuel()) {
    const m = h.mine;
    $("myStats").textContent = m.finished
      ? `Your duels: ${m.victories} won · ${m.defeats} lost · ${m.survived} drawn`
      : "No finished duels yet. Every result is proven on-chain.";
    return;
  }
  h.records.forEach((r) => {
    const li = document.createElement("li");
    const me = r.player.toLowerCase() === h.me.toLowerCase();
    if (me) li.className = "me";
    const addr = r.player.startsWith("0x");
    const who = addr ? `${r.player.slice(0, 6)}…${r.player.slice(-4)}${me ? " (you)" : ""}` : r.player;
    li.textContent = `${DIFFICULTY[r.difficulty]} · ${r.turns} turns · ${who}`;
    list.append(li);
  });
  const m = h.mine;
  $("myStats").textContent = m.finished
    ? `You: ${m.victories} won · ${m.defeats} lost · ${m.survived} survived${m.best ? ` · best ${m.best} turns` : ""}`
    : "Fastest victories, hardest first.";
}

async function loadHall() {
  if (!state.backend) return;
  try {
    state.hall = await state.backend.hall(busy);
  } catch (e) {
    console.error(e);
  }
  busy(null);
}

function renderDuel() {
  const box = $("scoutBox");
  box.innerHTML = "";
  const d = (state.backend as DuelBackend).duel;
  if (!d) return;
  const line = document.createElement("p");
  line.className = "muted small duel-line";
  line.textContent =
    d.status === 0
      ? `Duel #${d.id}: waiting for a rival. Seal your first orders now; they go in once someone joins.`
      : `Duel #${d.id} vs ${d.rival ? `${d.rival.slice(0, 6)}…${d.rival.slice(-4)}` : "?"} · you hold the ${d.side === 0 ? "bottom" : "top"} half`;
  box.append(line);
  if (d.side === 0 && d.status === 0) {
    const copy = document.createElement("button");
    copy.className = "btn";
    copy.textContent = "Copy invite link";
    copy.onclick = async () => {
      const link = (state.backend as DuelBackend).inviteLink();
      try {
        await navigator.clipboard.writeText(link);
        log("Invite link copied. Send it to your rival.", "good");
      } catch {
        log(`Invite link: ${link}`, "gold");
      }
    };
    box.append(copy);
  }
  if (d.canClaim) {
    const claimBtn = document.createElement("button");
    claimBtn.className = "btn primary";
    claimBtn.textContent = "Rival ran out of time: claim the win";
    claimBtn.onclick = claimForfeit;
    box.append(claimBtn);
  }
}

function renderWallet() {
  const w = state.wallet;
  const s = state.snap;
  const show = state.backend !== null && state.phase !== "watching";
  $("wallet").classList.toggle("hidden", !show);
  $("balance").textContent = w ? `${w.balance}` : "–";
  $("stakeShown").textContent = s?.stake != null ? `${s.stake}` : "none";
  $("stakeLabel").textContent = isDuel() ? "Wager this duel" : "Stake this descent";
  $("lgIntel").hidden = isDuel();
  $("lgZone").textContent = isDuel() || INVITE ? "Rival's half" : "Throne zones";
  $("claim").classList.toggle("hidden", !isChain() || !w || w.claimed);
  $("share").classList.toggle("hidden", !isSolo());
}

function render() {
  const s = state.snap;
  $("sA").textContent = String(state.split);
  $("sB").textContent = String(BUDGET - state.split);
  $("turn").textContent = s ? `turn ${s.turn} / ${MAX_TURNS}` : "turn –";
  $("mode").textContent = state.backend ? state.backend.label : "not started";
  $("setup").classList.toggle("hidden", state.phase !== "setup");
  $("orders").classList.toggle("hidden", state.phase !== "playing");
  $("watching").classList.toggle("hidden", state.phase !== "watching");
  $("over").classList.toggle("hidden", state.phase !== "over" && state.phase !== "revealed");
  $("finish").classList.toggle("hidden", state.phase !== "over");
  $("again").classList.toggle("hidden", state.phase !== "revealed");
  [0, 1].forEach((w) => $(`t${w}`).classList.toggle("down", Boolean(s?.down[w])));

  const hint =
    state.phase === "setup"
      ? INVITE
        ? `Throne at ${cellName(state.hq)}. You are joining duel #${INVITE}: your half is the top three rows.`
        : `Throne at ${cellName(state.hq)}. Each warlord's throne hides in its dashed 3×3 zone, with a guard nearby.`
      : state.phase === "playing"
        ? "You only see the cells next to your armies. Everything else is ciphertext."
        : state.phase === "watching"
          ? "You are watching through the player's eyes. Their fog is your fog."
          : state.phase === "over"
            ? "Prove the result on-chain to lift the fog."
            : "The fog has lifted: this is what was really down there.";
  $("hint").textContent = hint;

  if (state.phase === "playing") {
    renderOrders();
    if (isDuel()) renderDuel();
    else renderScout();
  }
  $("thronesPanel").hidden = isDuel();
  renderWallet();
  renderHall();
  document.querySelectorAll<HTMLButtonElement>("#diffSeg button").forEach((b) => {
    b.setAttribute("aria-checked", String(Number(b.dataset.d) === state.difficulty));
    b.disabled = state.phase !== "setup";
  });
  renderBoard();
}

function select(i: number) {
  if (state.phase !== "playing") return;
  state.selected = i;
  render();
}

function setOrder(i: number, o: Order) {
  state.orders[i] = o;
  state.selected = i;
  render();
}

// -------------------------------------------------------------------------------------------------
// Flow
// -------------------------------------------------------------------------------------------------

function chronicle(prev: Snapshot, next: Snapshot, orders: Order[]) {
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
      log(`Turn ${next.turn}: the ${WARLORD[w]} throne falls! Its armies scatter.`, "good");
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
          : "The House took your throne or broke both armies."
        : duel
          ? `${MAX_TURNS} turns and both thrones still stand.`
          : `You held out for ${MAX_TURNS} turns.`;
  log(`The game is over: ${outcome}.`, outcome === "Victory" ? "good" : outcome === "Defeat" ? "bad" : "gold");
}

async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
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

async function begin(backend: Backend, connect?: () => Promise<Snapshot | null>) {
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
  state.ghosts = [null, null, null, null];
  await refreshWallet();
  await loadHall();
  if (isOver(snap)) enterOver();
  render();
}

let sealing = false;

async function seal() {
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

async function refreshWallet() {
  if (!state.backend) return;
  const w = await run(() => state.backend!.wallet(busy));
  if (w) state.wallet = w;
}

async function scout(foe: number) {
  if (!state.backend || !state.snap) return;
  const next = await run(() => state.backend!.scout(foe, busy));
  if (!next) return;
  state.snap = next;
  const intel = next.intel[foe];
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

async function finish() {
  const rv = await run(() => state.backend!.finish(busy));
  if (!rv) return;
  state.reveal = rv;
  state.phase = "revealed";
  // The proven on-chain outcome is authoritative (forfeits, simultaneous falls, draws).
  $("overTitle").textContent = rv.outcome === "Survived" ? "You survived" : rv.outcome;
  if (isDuel())
    $("overText").textContent =
      rv.outcome === "Victory"
        ? "Proven on-chain: the duel is yours."
        : rv.outcome === "Defeat"
          ? "Proven on-chain: your rival won."
          : "Proven on-chain: a draw. Wagers were refunded.";
  if (isDuel()) {
    log(`Final result: ${rv.outcome}. Your rival's throne was at ${cellName(rv.foeHq[0])}.`, "gold");
    const decoys = rv.foes.filter((f) => f.s === 0 && alive(f)).length;
    if (decoys)
      log(`${decoys} of your rival's surviving armies ${decoys > 1 ? "were decoys" : "was a decoy"}.`, "gold");
  } else {
    const temper = (a: number) => (a >= 2 ? "hunted you half the time" : "mostly wandered");
    rv.foeHq.forEach((h, w) =>
      log(`The ${WARLORD[w]} throne was at ${cellName(h)}; that warlord ${temper(rv.aggression[w])}.`, "gold"),
    );
    const decoys = rv.foes.filter((f) => f.s === 0 && alive(f)).length;
    if (decoys) log(`${decoys} of the surviving House armies were decoys.`, "gold");
  }
  if (rv.proof) log("Outcome proven on-chain with a Zama KMS signature.", "good");
  await loadHall();
  if (rv.payout !== undefined)
    log(`Stake settled: ${rv.payout} embers paid back to you.`, rv.payout > 0 ? "good" : "bad");
  await refreshWallet();
  render();
}

// -------------------------------------------------------------------------------------------------
// Wiring
// -------------------------------------------------------------------------------------------------

$<HTMLInputElement>("splitRange").oninput = (e) => {
  state.split = Number((e.target as HTMLInputElement).value);
  render();
};
document.querySelectorAll<HTMLButtonElement>("#diffSeg button").forEach((b) => {
  b.onclick = () => {
    state.difficulty = Number(b.dataset.d) as Difficulty;
    render();
  };
});
const help = $<HTMLDialogElement>("help");
/** Whether the visitor has seen the rules, so the first-visit dialog never repeats what they already opened. */
let helpSeen = false;
const remember = () => {
  helpSeen = true;
  try {
    localStorage.setItem("thepit.seenHelp", "1");
  } catch {
    /* storage unavailable: remembered for this page only */
  }
};
document.querySelectorAll<HTMLElement>("[data-help]").forEach(
  (b) =>
    (b.onclick = () => {
      remember();
      help.showModal();
    }),
);
// Page chrome: the fog in the hero, the nav that solidifies on scroll, and the live-contracts table.
startHero($<HTMLCanvasElement>("heroFog"));
const nav = $("nav");
const onScroll = () => nav.classList.toggle("scrolled", scrollY > 40);
addEventListener("scroll", onScroll, { passive: true });
onScroll();
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const where = (a: string) =>
  LOCAL
    ? `<code>${short(a)}</code> · local node`
    : `<a href="https://sepolia.etherscan.io/address/${a}">${short(a)}</a> · Sepolia`;
for (const [row, addr] of [
  ["row-pit", PIT_ADDRESS],
  ["row-duel", ARENA_ADDRESS],
] as const) {
  if (!addr || !/^0x[0-9a-fA-F]{40}$/.test(addr)) continue;
  $(row).querySelector("td.addr")!.innerHTML = where(addr);
  $(row).querySelector(".pill")!.outerHTML = '<span class="pill ok">live</span>';
}
if (!LOCAL && PIT_ADDRESS === SEPOLIA.pit) $("embersAddr").innerHTML = where(SEPOLIA.embers);
// Open the rules on a first visit only once the player scrolls to the board, not over the landing page.
try {
  if (!localStorage.getItem("thepit.seenHelp")) {
    const seen = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting) return;
        seen.disconnect();
        if (!helpSeen && !help.open && !state.backend) help.showModal();
        remember();
      },
      { threshold: 0.3 },
    );
    seen.observe($("board"));
  }
} catch {
  /* storage unavailable: skip the first-visit dialog */
}
const why = chainAvailable(PIT_ADDRESS);
$<HTMLButtonElement>("playChain").disabled = why !== null;
$("chainNote").textContent =
  why ??
  `Every game is encrypted on ${LOCAL ? "a local FHEVM node" : "Sepolia"}: you need a wallet with a little ${LOCAL ? "test" : "Sepolia"} ETH. Contract ${PIT_ADDRESS!.slice(0, 6)}…${PIT_ADDRESS!.slice(-4)}.`;
if (!window.ethereum && onPhone() && !LOCAL) {
  // One tap reopens this exact page (invite links included) inside MetaMask's built-in browser.
  const open = document.createElement("a");
  open.className = "btn primary wide";
  open.href = `https://metamask.app.link/dapp/${location.host}${location.pathname}${location.search}`;
  open.textContent = "Open in MetaMask";
  $("chainNote").after(open);
}
const duelWhy = chainAvailable(ARENA_ADDRESS);
const duelBtn = $<HTMLButtonElement>("playDuel");
duelBtn.textContent = INVITE ? `Join duel #${INVITE}` : "Duel a rival (Sepolia)";
duelBtn.disabled = duelWhy !== null;
if (INVITE) {
  requestAnimationFrame(() => $("play").scrollIntoView());
  duelBtn.classList.add("primary");
  log(`You were invited to duel #${INVITE}. Hide your throne in the top half, then press Join.`, "gold");
}
$("lobbyBtn").onclick = async () => {
  if (duelWhy) {
    log(duelWhy, "bad");
    return;
  }
  const list = $("lobbyList");
  const found = await run(async () => {
    busy("Loading wallet support…");
    const { DuelBackend } = await import("./duel");
    const b = new DuelBackend(ARENA_ADDRESS!);
    await b.connect(busy);
    busy("Looking for open duels…");
    return b.openDuels();
  });
  if (!found) return;
  list.innerHTML = "";
  if (!found.length) {
    const li = document.createElement("li");
    li.className = "muted small";
    li.textContent = "No open duels right now. Open one with “Duel a rival” and share the link.";
    list.append(li);
    return;
  }
  for (const d of found) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    const u = new URL(location.href);
    u.searchParams.set("duel", String(d.id));
    u.searchParams.set("arena", ARENA_ADDRESS!);
    a.href = u.toString();
    a.textContent = `Duel #${d.id}`;
    li.append(a, document.createTextNode(` · opened by ${d.creator.slice(0, 6)}…${d.creator.slice(-4)}`));
    list.append(li);
  }
};
duelBtn.onclick = async () => {
  if (state.backend) return;
  busy("Loading wallet support…");
  const { DuelBackend } = await import("./duel");
  const b = new DuelBackend(ARENA_ADDRESS!, INVITE);
  begin(b, async () => {
    await b.connect(busy);
    return b.resume(busy);
  }).then(() => {
    if (state.backend === b && b.duel?.side === 0 && b.duel.status === 0)
      log(`Duel #${b.duel.id} is open. Use "Copy invite link" and send it to your rival.`, "gold");
  });
};
// Start fetching the wallet code as soon as a player shows intent (hover, focus, touch).
const warm = (load: () => Promise<unknown>) => {
  let started = false;
  return () => {
    if (!started) {
      started = true;
      void load().catch(() => (started = false));
    }
  };
};
const warmChain = warm(() => import("./chain"));
const warmDuel = warm(() => import("./duel"));
for (const [id, fn] of [
  ["playChain", warmChain],
  ["watchBtn", warmChain],
  ["playDuel", warmDuel],
] as const) {
  for (const ev of ["pointerenter", "focus", "touchstart"]) $(id).addEventListener(ev, fn, { passive: true });
}

$("playChain").onclick = async () => {
  if (state.backend) return;
  busy("Loading wallet support…");
  const { SepoliaBackend } = await import("./chain");
  const b = new SepoliaBackend(PIT_ADDRESS!);
  begin(b, async () => {
    await b.connect(busy);
    return b.resume(busy);
  });
};
$("watchBtn").onclick = async () => {
  const who = $<HTMLInputElement>("watchInput").value.trim();
  if (why || !/^0x[0-9a-fA-F]{40}$/.test(who)) {
    log(why ?? "Enter a valid 0x… address to watch.", "bad");
    return;
  }
  if (state.backend) return;
  (document.activeElement as HTMLElement | null)?.blur();
  busy("Loading wallet support…");
  const { SepoliaBackend } = await import("./chain");
  const b = new SepoliaBackend(PIT_ADDRESS!, who);
  state.backend = b;
  const snap = await run(async () => {
    await b.connect(busy);
    return b.resume(busy);
  });
  if (!snap) {
    state.backend = null;
    render();
    return;
  }
  state.snap = snap;
  state.phase = "watching";
  log(`Watching ${who.slice(0, 6)}…${who.slice(-4)} at turn ${snap.turn}.`, "gold");
  render();
};
$("refresh").onclick = async () => {
  const b = state.backend as SepoliaBackend;
  const snap = await run(() => b.refresh(busy));
  if (snap) {
    if (state.snap) chronicle(state.snap, snap, [0, 0]);
    state.snap = snap;
    render();
  }
};
$("claim").onclick = async () => {
  const w = await run(() => state.backend!.claim(busy));
  if (w) {
    state.wallet = w;
    log("100 embers claimed. Your balance is encrypted: only you can read it.", "good");
    render();
  }
};
$("friendBtn").onclick = async () => {
  const friend = $<HTMLInputElement>("friendInput").value.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(friend)) {
    log("Enter a valid 0x… address for your friend.", "bad");
    return;
  }
  const ok = await run(async () => {
    await (state.backend as SepoliaBackend).delegate(friend, busy);
    return true;
  });
  if (ok) log(`${friend.slice(0, 6)}…${friend.slice(-4)} can watch your games for 24 h (Zama ACL delegation).`, "good");
};
$("seal").onclick = seal;
$("finish").onclick = finish;
$("again").onclick = () => {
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
};

const KEY_ORDER: Record<string, Order> = { ArrowUp: 1, ArrowDown: 2, ArrowLeft: 3, ArrowRight: 4, " ": 0 };
window.addEventListener("keydown", (e) => {
  if (state.phase !== "playing" || !$("busy").classList.contains("hidden")) return;
  if (e.key === "1" || e.key === "2") select(Number(e.key) - 1);
  else if (e.key in KEY_ORDER) {
    e.preventDefault();
    if (alive(state.snap!.mine[state.selected])) setOrder(state.selected, KEY_ORDER[e.key]);
  } else if (e.key === "Enter") {
    // Never let Enter also "click" a focused button (e.g. the hidden Play button: that restarted the game).
    e.preventDefault();
    seal();
  }
});

render();
if (!INVITE)
  log("Two warlords hide their thrones in the top half. Find them, take them, keep yours. Or duel a human rival.");
