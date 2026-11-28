import { chainAvailable, SepoliaBackend } from "./chain";
import { PracticeBackend } from "./practice";
import {
  BUDGET,
  MAX_TURNS,
  SIZE,
  type Backend,
  type Cell,
  type Order,
  type Reveal,
  type Snapshot,
  isOver,
} from "./types";

const PIT_ADDRESS: string | undefined =
  new URLSearchParams(location.search).get("pit") ??
  (import.meta.env.VITE_PIT_ADDRESS as string | undefined) ??
  undefined;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const ARMY = ["A", "B"];
const WARLORD = ["West", "East"];
const ORDER_LABEL: Record<Order, string> = { 0: "hold", 1: "north", 2: "south", 3: "west", 4: "east" };
const ARROW: Record<Order, string> = { 0: "", 1: "▲", 2: "▼", 3: "◀", 4: "▶" };
const ARROW_CLASS: Record<Order, string> = { 0: "", 1: "n", 2: "s", 3: "w", 4: "e" };

type Phase = "setup" | "playing" | "over" | "revealed";

const state = {
  phase: "setup" as Phase,
  backend: null as Backend | null,
  hq: { r: 5, c: 2 } as Cell,
  split: 6,
  snap: null as Snapshot | null,
  orders: [0, 0] as Order[],
  selected: 0,
  reveal: null as Reveal | null,
};

const cellName = (p: Cell) => `${"ABCDEF"[p.c]}${p.r + 1}`;
const alive = (p: Cell) => p.r < SIZE;
const inZone = (r: number, c: number) => r <= 1 && (c <= 1 || c >= 4);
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
      cell.setAttribute("role", "gridcell");
      cell.setAttribute("aria-label", cellName({ r, c }));
      const stack = document.createElement("div");
      stack.className = "stack";
      cell.append(stack);
      const here = (p: Cell) => p.r === r && p.c === c;

      if (inZone(r, c)) cell.classList.add("zone");

      if (state.phase === "setup") {
        if (r >= 3) {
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
            if (here(h)) stack.append(throne(`foe${s.down[w] ? " fallen" : ""}`, `${WARLORD[w]} throne`));
          });
          rv.foes.forEach((f, i) => {
            if (here(f)) stack.append(unit(`${f.s}`, "foe revealed", `${WARLORD[i >> 1]} army, strength ${f.s}`));
          });
        } else {
          s.view.forEach((v, i) => {
            if (alive(v) && here(v)) stack.append(unit("?", "foe", `A ${WARLORD[i >> 1]} army. Strength unknown.`));
          });
        }
        s.mine.forEach((m, i) => {
          if (!alive(m) || !here(m)) return;
          const sel = state.phase === "playing" && state.selected === i ? " sel" : "";
          const u = unit(`${ARMY[i]}<small>${m.s}</small>`, `mine${sel}`, `Army ${ARMY[i]}, strength ${m.s}`);
          u.style.cursor = "pointer";
          u.onclick = () => select(i);
          stack.append(u);
          const o = state.orders[i];
          if (state.phase === "playing" && o) {
            const a = document.createElement("span");
            a.className = `arrow ${ARROW_CLASS[o]}`;
            a.textContent = ARROW[o];
            cell.append(a);
          }
        });
      }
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

function render() {
  const s = state.snap;
  $("sA").textContent = String(state.split);
  $("sB").textContent = String(BUDGET - state.split);
  $("turn").textContent = s ? `turn ${s.turn} / ${MAX_TURNS}` : "turn –";
  $("mode").textContent = state.backend ? state.backend.label : "not started";
  $("setup").classList.toggle("hidden", state.phase !== "setup");
  $("orders").classList.toggle("hidden", state.phase !== "playing");
  $("over").classList.toggle("hidden", state.phase !== "over" && state.phase !== "revealed");
  $("finish").classList.toggle("hidden", state.phase !== "over");
  $("again").classList.toggle("hidden", state.phase !== "revealed");
  [0, 1].forEach((w) => $(`t${w}`).classList.toggle("down", Boolean(s?.down[w])));

  const hint =
    state.phase === "setup"
      ? `Throne at ${cellName(state.hq)}. Warlord thrones hide in the dashed corners.`
      : state.phase === "playing"
        ? "You only see the cells next to your armies. Everything else is ciphertext."
        : state.phase === "over"
          ? "Prove the result on-chain to lift the fog."
          : "The fog has lifted: this is what was really down there.";
  $("hint").textContent = hint;

  if (state.phase === "playing") renderOrders();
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
  $("overTitle").textContent = outcome === "Victory" ? "Victory" : outcome === "Defeat" ? "Defeat" : "You survived";
  $("overText").textContent =
    outcome === "Victory"
      ? "Both warlord thrones are yours."
      : outcome === "Defeat"
        ? "The House took your throne or broke both armies."
        : `You held out for ${MAX_TURNS} turns.`;
  log(`The game is over: ${outcome}.`, outcome === "Victory" ? "good" : outcome === "Defeat" ? "bad" : "gold");
}

async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    console.error(e);
    const msg = (e as { shortMessage?: string; message?: string }).shortMessage ?? (e as Error).message ?? String(e);
    log(`Error: ${msg}`, "bad");
    return undefined;
  } finally {
    busy(null);
  }
}

async function begin(backend: Backend, connect?: () => Promise<Snapshot | null>) {
  state.backend = backend;
  render();
  const snap = await run(async () => {
    const resumed = connect ? await connect() : null;
    if (resumed) {
      log(`Resumed your game at turn ${resumed.turn}.`, "gold");
      return resumed;
    }
    return backend.start(state.hq, state.split, BUDGET - state.split, busy);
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
  log(`You descend. Throne hidden at ${cellName(snap.hq)}; armies of ${snap.mine[0].s} and ${snap.mine[1].s}.`);
  if (isOver(snap)) enterOver();
  render();
}

async function seal() {
  if (state.phase !== "playing" || !state.backend || !state.snap) return;
  const orders = [...state.orders] as Order[];
  const prev = state.snap;
  const next = await run(() => state.backend!.play(orders[0], orders[1], busy));
  if (!next) return;
  state.snap = next;
  state.orders = [0, 0];
  chronicle(prev, next, orders);
  if (isOver(next)) enterOver();
  render();
}

async function finish() {
  const rv = await run(() => state.backend!.finish(busy));
  if (!rv) return;
  state.reveal = rv;
  state.phase = "revealed";
  const temper = (a: number) => (a >= 2 ? "hunted you half the time" : "mostly wandered");
  rv.foeHq.forEach((h, w) =>
    log(`The ${WARLORD[w]} throne was at ${cellName(h)}; that warlord ${temper(rv.aggression[w])}.`, "gold"),
  );
  const decoys = rv.foes.filter((f) => f.s === 0 && alive(f)).length;
  if (decoys) log(`${decoys} of the surviving House armies were decoys.`, "gold");
  if (rv.proof) log("Outcome proven on-chain with a Zama KMS signature.", "good");
  render();
}

// -------------------------------------------------------------------------------------------------
// Wiring
// -------------------------------------------------------------------------------------------------

$<HTMLInputElement>("splitRange").oninput = (e) => {
  state.split = Number((e.target as HTMLInputElement).value);
  render();
};
$("playPractice").onclick = () => begin(new PracticeBackend());
const why = chainAvailable(PIT_ADDRESS);
$<HTMLButtonElement>("playChain").disabled = why !== null;
$("chainNote").textContent = why ?? `Contract ${PIT_ADDRESS!.slice(0, 6)}…${PIT_ADDRESS!.slice(-4)} on Sepolia.`;
$("playChain").onclick = () => {
  const b = new SepoliaBackend(PIT_ADDRESS!);
  begin(b, async () => {
    await b.connect(busy);
    return b.resume(busy);
  });
};
$("seal").onclick = seal;
$("finish").onclick = finish;
$("again").onclick = () => {
  Object.assign(state, { phase: "setup", backend: null, snap: null, reveal: null, orders: [0, 0], selected: 0 });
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
  } else if (e.key === "Enter") seal();
});

render();
log("Two warlords hide their thrones in the top corners. Find them, take them, keep yours.");
