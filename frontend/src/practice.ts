// Practice mode: the same rules as contracts/ThePit.sol, run in plain JavaScript in the browser.
// Nothing here is private (the House lives in this tab's memory); it exists so anyone can learn
// the game without a wallet. The real game is the Sepolia backend.
import {
  BUDGET,
  DEAD,
  MAX_STAKE,
  SCOUT_PRICE,
  SIZE,
  type Army,
  type Backend,
  type Cell,
  type Difficulty,
  type Hall,
  type HallRecord,
  type Order,
  type Reveal,
  type Snapshot,
  type Wallet,
  isOver,
  payoutFor,
} from "./types";

const R = (n: number) => Math.floor(Math.random() * n);

function step(a: Army, n: boolean, s: boolean, w: boolean, e: boolean) {
  a.r = a.r + (s ? 1 : 0) - (n ? 1 : 0);
  a.c = a.c + (e ? 1 : 0) - (w ? 1 : 0);
}

function moveMine(a: Army, o: Order) {
  const alive = a.r < SIZE;
  step(
    a,
    o === 1 && a.r > 0 && alive,
    o === 2 && a.r < SIZE - 1,
    o === 3 && a.c > 0 && alive,
    o === 4 && a.c < SIZE - 1,
  );
}

export class PracticeBackend implements Backend {
  readonly label = "Practice (in your browser, not private)";
  readonly kind = "practice" as const;
  private turn = 0;
  private hq: Cell = { r: 5, c: 0 };
  private mine: Army[] = [];
  private foes: Army[] = [];
  private foeHq: Cell[] = [];
  private aggression: number[] = [];
  private lost = false;
  private down: [boolean, boolean] = [false, false];
  private view: Cell[] = [];
  private balance = 100; // practice embers: everyone starts with one faucet claim
  private staked: number | null = null;
  private intel: ({ s: number; turn: number } | null)[] = [null, null, null, null];

  private difficulty: Difficulty = 1;

  async start(hq: Cell, s0: number, s1: number, difficulty: Difficulty = 1): Promise<Snapshot> {
    this.difficulty = difficulty;
    const r = Math.max(Math.min(hq.r, SIZE - 1), 3);
    const c = Math.min(hq.c, SIZE - 1);
    let a = Math.min(s0, BUDGET);
    let b = Math.min(s1, BUDGET);
    if (a + b > BUDGET) a = b = BUDGET / 2;
    this.hq = { r, c };
    this.mine = [
      { r, c, s: a },
      { r, c, s: b },
    ];
    // Thrones anywhere in a 3x3 zone (rows 0..2; cols 0..2 West, 3..5 East).
    this.foeHq = [
      { r: R(3), c: R(3) },
      { r: R(3), c: 3 + R(3) },
    ];
    this.aggression = [difficulty + R(2), difficulty + R(2)];
    // Foes 0 and 2 attack (strength 0..7, 0 = decoy); foes 1 and 3 guard their throne (strength 3..6).
    this.foes = [0, 1, 2, 3].map((i) => ({ r: R(2), c: R(4) + (i < 2 ? 0 : 2), s: i % 2 ? 3 + R(4) : R(8) }));
    this.view = this.foes.map(() => ({ r: DEAD, c: DEAD }));
    this.turn = 0;
    this.staked = null;
    this.intel = [null, null, null, null];
    this.lost = false;
    this.down = [false, false];
    return this.snapshot();
  }

  async play(o0: Order, o1: Order): Promise<Snapshot> {
    // commitOrders
    moveMine(this.mine[0], o0);
    moveMine(this.mine[1], o1);
    this.foes.forEach((f, i) => {
      const alive = f.r < SIZE;
      const guard = i % 2 === 1;
      const roll = R(4);
      // Attackers chase your throne (temper+1)/4 of the time; guards return home temper/4 of the time.
      const chase = guard ? roll < this.aggression[i >> 1] : roll <= this.aggression[i >> 1];
      const t = guard ? this.foeHq[i >> 1] : this.hq;
      const nN = t.r < f.r;
      const nS = t.r > f.r;
      const rowDone = !(nN || nS);
      const toward = [nN, nS, rowDone && t.c < f.c, rowDone && t.c > f.c];
      const d = R(4);
      const wander = [d === 0 && f.r > 0, d === 1 && f.r < SIZE - 1, d === 2 && f.c > 0, d === 3 && f.c < SIZE - 1];
      const go = toward.map((t, k) => (chase ? t : wander[k]) && alive);
      step(f, go[0], go[1], go[2], go[3]);
    });

    // resolve: battles
    for (const m of this.mine) {
      for (const f of this.foes) {
        if (!(m.r === f.r && m.c === f.c)) continue;
        const mWins = m.s > f.s;
        const fWins = f.s > m.s;
        const ms = m.s;
        const fs = f.s;
        m.s = mWins ? ms - fs : 0;
        f.s = fWins ? fs - ms : 0;
        if (!mWins) Object.assign(m, { r: DEAD, c: DEAD });
        if (!fWins) Object.assign(f, { r: DEAD, c: DEAD });
      }
    }
    // thrones
    const occ = (a: Army, p: Cell) => a.r === p.r && a.c === p.c && a.s > 0;
    this.lost =
      this.lost || this.foes.some((f) => occ(f, this.hq)) || (this.mine[0].r === DEAD && this.mine[1].r === DEAD);
    for (const w of [0, 1]) {
      this.down[w] = this.down[w] || this.mine.some((m) => occ(m, this.foeHq[w]));
      if (this.down[w]) for (const k of [0, 1]) this.foes[w * 2 + k] = { r: DEAD, c: DEAD, s: 0 };
    }
    // vision
    this.view = this.foes.map((f) =>
      this.mine.some((m) => f.r <= m.r + 1 && m.r <= f.r + 1 && f.c <= m.c + 1 && m.c <= f.c + 1)
        ? { r: f.r, c: f.c }
        : { r: DEAD, c: DEAD },
    );
    this.turn += 1;
    return this.snapshot();
  }

  async hall(): Promise<Hall> {
    return loadLocal();
  }

  async wallet(): Promise<Wallet> {
    return { balance: this.balance, claimed: true };
  }

  async claim(): Promise<Wallet> {
    return this.wallet();
  }

  async stake(amount: number): Promise<Snapshot> {
    if (this.turn !== 0 || this.staked !== null) throw new Error("You can only stake once, before your first turn");
    const wanted = Math.min(amount, MAX_STAKE);
    const taken = wanted <= this.balance ? wanted : 0; // ERC-7984: insufficient balance moves 0
    this.balance -= taken;
    this.staked = taken;
    return this.snapshot();
  }

  async scout(foe: number): Promise<Snapshot> {
    const seen = this.view[foe].r !== DEAD;
    const ok = seen && this.balance >= SCOUT_PRICE;
    if (ok) {
      this.balance -= SCOUT_PRICE;
      this.intel[foe] = { s: this.foes[foe].s, turn: this.turn };
    }
    return this.snapshot();
  }

  async finish(): Promise<Reveal> {
    const outcome = isOver(this.snapshot());
    if (!outcome) throw new Error("The game is not over yet");
    const payout = payoutFor(outcome, this.staked);
    recordLocal(outcome, this.turn, this.difficulty);
    this.balance += payout;
    return {
      payout: this.staked === null ? undefined : payout,
      outcome,
      foes: this.foes.map((f) => ({ ...f })),
      foeHq: this.foeHq.map((h) => ({ ...h })),
      aggression: [...this.aggression],
    };
  }

  private snapshot(): Snapshot {
    return {
      turn: this.turn,
      mine: this.mine.map((a) => ({ ...a })),
      hq: { ...this.hq },
      view: this.view.map((v) => ({ ...v })),
      lost: this.lost,
      down: [...this.down] as [boolean, boolean],
      stake: this.staked,
      intel: this.intel.map((i) => (i ? { ...i } : null)),
    };
  }
}

// Practice Hall of Fame: kept in this browser only (localStorage), never shared.
const KEY = "thepit.practice.hall.v1";
const ME = "you (practice)";

function loadLocal(): Hall {
  const empty: Hall = {
    records: [],
    mine: { finished: 0, victories: 0, defeats: 0, survived: 0, best: null },
    me: ME,
  };
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...empty, ...(JSON.parse(raw) as Hall) } : empty;
  } catch {
    return empty;
  }
}

function recordLocal(outcome: string, turns: number, difficulty: Difficulty) {
  const h = loadLocal();
  h.mine.finished += 1;
  if (outcome === "Defeat") h.mine.defeats += 1;
  else if (outcome === "Survived") h.mine.survived += 1;
  else {
    h.mine.victories += 1;
    h.mine.best = h.mine.best === null ? turns : Math.min(h.mine.best, turns);
    const rec: HallRecord = { player: ME, turns, difficulty, gameId: Date.now() };
    h.records = [...h.records, rec]
      .sort((a, b) => b.difficulty - a.difficulty || a.turns - b.turns || a.gameId - b.gameId)
      .slice(0, 10);
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(h));
  } catch {
    /* storage unavailable: the board just will not persist */
  }
}
