// Draws the board and the side panels from the game state. Nothing here talks to the chain.
import type { DuelBackend } from "./duel";
import { INVITE } from "./config";
import {
  ARMY,
  ARROW,
  ARROW_CLASS,
  GHOST_TURNS,
  ORDER_LABEL,
  WARLORD,
  alive,
  cellName,
  foeName,
  inZone,
  isChain,
  isDuel,
  isSolo,
  near,
  state,
} from "./state";
import { BUDGET, DIFFICULTY, MAX_TURNS, SCOUT_PRICE, SIZE, type Cell, type Order } from "./types";
import { $, log, short } from "./ui";

/** Actions the panels trigger that need the chain; the game module plugs them in. */
export const hooks = {
  scout: (_foe: number): Promise<void> | void => undefined,
  claimForfeit: (): Promise<void> | void => undefined,
};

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
    b.onclick = () => hooks.scout(i);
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
    const who = addr ? `${short(r.player)}${me ? " (you)" : ""}` : r.player;
    li.textContent = `${DIFFICULTY[r.difficulty]} · ${r.turns} turns · ${who}`;
    list.append(li);
  });
  const m = h.mine;
  $("myStats").textContent = m.finished
    ? `You: ${m.victories} won · ${m.defeats} lost · ${m.survived} survived${m.best ? ` · best ${m.best} turns` : ""}`
    : "Fastest victories, hardest first.";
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
      : `Duel #${d.id} vs ${d.rival ? `${short(d.rival)}` : "?"} · you hold the ${d.side === 0 ? "bottom" : "top"} half`;
  box.append(line);
  if (d.status === 1) {
    // Both players seal every turn in secret and the second seal resolves it, so it is always "your move"
    // until you have sealed. Say where the rival stands and how long is left: a missed deadline forfeits.
    const clock = document.createElement("p");
    clock.id = "duelClock";
    clock.className = "duel-clock";
    clock.setAttribute("aria-live", "polite");
    box.append(clock);
    renderDuelClock();
  }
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
    claimBtn.onclick = () => hooks.claimForfeit();
    box.append(claimBtn);
  }
}

/** The duel's turn status and countdown. Cheap: updates one line, so it can run every second. */
export function renderDuelClock() {
  const el = document.getElementById("duelClock");
  const b = state.backend as DuelBackend | null;
  const d = b?.duel;
  if (!el || !b || !d || d.status !== 1) return;
  const left = b.secondsLeft();
  const clock = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  const rivalSealed = d.committed[1 - d.side];
  el.classList.toggle("urgent", left > 0 && left < 180 && !d.committed[d.side]);
  el.textContent =
    left === 0
      ? d.committed[d.side] && !rivalSealed
        ? "Your rival missed the deadline."
        : "The deadline has passed. Seal now: your rival can claim the win if you do not."
      : d.committed[d.side]
        ? `You sealed this turn. Waiting for your rival (${clock} left).`
        : rivalSealed
          ? `Your rival has sealed. Your turn: ${clock} left to seal, or you forfeit.`
          : `Both of you choose at once. ${clock} left to seal, or you forfeit.`;
}

function renderWallet() {
  const w = state.wallet;
  const s = state.snap;
  // Hidden until the wallet has been read (a game restored on page load does not ask the wallet for it).
  const show = state.backend !== null && state.wallet !== null && state.phase !== "watching";
  $("wallet").classList.toggle("hidden", !show);
  $("balance").textContent = w ? `${w.balance}` : "–";
  $("stakeShown").textContent = s?.stake != null ? `${s.stake}` : "none";
  $("stakeLabel").textContent = isDuel() ? "Wager this duel" : "Stake this descent";
  $("lgIntel").hidden = isDuel();
  $("lgZone").textContent = isDuel() || INVITE ? "Rival's half" : "Throne zones";
  $("claim").classList.toggle("hidden", !isChain() || !w || w.claimed);
  $("share").classList.toggle("hidden", !isSolo());
}

export function render() {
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

  $("ordersEyebrow").textContent = isDuel() ? "Your move · both players seal each turn" : "Your move";
  const sealedAlready =
    isDuel() && (state.backend as DuelBackend).duel?.committed[(state.backend as DuelBackend).duel!.side];
  $("seal").textContent = sealedAlready ? "Sealed · wait for your rival" : "Seal orders";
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

export function select(i: number) {
  if (state.phase !== "playing") return;
  state.selected = i;
  render();
}

export function setOrder(i: number, o: Order) {
  state.orders[i] = o;
  state.selected = i;
  render();
}
