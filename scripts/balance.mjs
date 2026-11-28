/* global process, console */
// Plaintext balance simulator for ThePit. Mirrors contracts/ThePit.sol rules.
// Usage: node scripts/balance.mjs [games]
const SIZE = 6,
  DEAD = 31;
const P = {
  MAX_TURNS: +(process.env.MAX_TURNS ?? 30),
  FOE_STR: +(process.env.FOE_STR ?? 8),
  FOE_ROWS: +(process.env.FOE_ROWS ?? 2),
  BUDGET: +(process.env.BUDGET ?? 12),
  AGG_BASE: +(process.env.AGG_BASE ?? 1),
};
const R = (n) => Math.floor(Math.random() * n);

function battle(m, f) {
  if (!(m.r === f.r && m.c === f.c)) return;
  const mw = m.s > f.s,
    fw = f.s > m.s,
    ms = m.s,
    fs = f.s;
  m.s = mw ? ms - fs : 0;
  f.s = fw ? fs - ms : 0;
  if (!mw) {
    m.r = DEAD;
    m.c = DEAD;
  }
  if (!fw) {
    f.r = DEAD;
    f.c = DEAD;
  }
}
const occ = (a, r, c) => a.r === r && a.c === c && a.s > 0;
function step(a, d) {
  // d: 0 hold 1 n 2 s 3 w 4 e
  if (a.r >= SIZE) return;
  if (d === 1 && a.r > 0) a.r--;
  if (d === 2 && a.r < SIZE - 1) a.r++;
  if (d === 3 && a.c > 0) a.c--;
  if (d === 4 && a.c < SIZE - 1) a.c++;
}
const toward = (a, t) => (a.r > t.r ? 1 : a.r < t.r ? 2 : a.c > t.c ? 3 : a.c < t.c ? 4 : 0);

function play(strategy) {
  const hq = { r: 3 + R(3), c: R(6) };
  const [s0, s1] = strategy.split;
  const g = {
    hq,
    mine: [
      { r: hq.r, c: hq.c, s: s0 },
      { r: hq.r, c: hq.c, s: s1 },
    ],
    foeHq: [
      { r: R(2), c: R(2) },
      { r: R(2), c: 4 + R(2) },
    ],
    aggr: [P.AGG_BASE + R(2), P.AGG_BASE + R(2)],
    foes: [0, 1, 2, 3].map((i) => ({ r: R(P.FOE_ROWS), c: R(4) + (i < 2 ? 0 : 2), s: R(P.FOE_STR) })),
    lost: false,
    down: [false, false],
    mem: { searched: new Set() },
  };
  for (let t = 0; t < P.MAX_TURNS; t++) {
    const o = strategy.orders(g, t);
    step(g.mine[0], o[0]);
    step(g.mine[1], o[1]);
    g.foes.forEach((f, i) => {
      const chase = R(4) < g.aggr[i >> 1];
      if (f.r >= SIZE) return;
      if (chase) step(f, toward(f, g.hq));
      else {
        const d = R(4);
        step(f, [1, 2, 3, 4][d]);
      }
    });
    for (const m of g.mine) for (const f of g.foes) battle(m, f);
    g.lost = g.lost || g.foes.some((f) => occ(f, hq.r, hq.c)) || (g.mine[0].r === DEAD && g.mine[1].r === DEAD);
    for (const w of [0, 1]) {
      g.down[w] = g.down[w] || g.mine.some((m) => occ(m, g.foeHq[w].r, g.foeHq[w].c));
      if (g.down[w]) for (const k of [0, 1]) g.foes[w * 2 + k] = { r: DEAD, c: DEAD, s: 0 };
    }
    if (g.lost) return ["defeat", t + 1];
    if (g.down[0] && g.down[1]) return ["victory", t + 1];
  }
  return ["survived", P.MAX_TURNS];
}

// A fair player: knows only its own state and the throne zones (top-left / top-right 2x2), not exact cells.
const zoneCells = [
  [0, 0],
  [0, 1],
  [1, 1],
  [1, 0],
  [0, 5],
  [0, 4],
  [1, 4],
  [1, 5],
].map(([r, c]) => ({ r, c }));
function raider(splitRaid, splitGuard) {
  return {
    split: [splitRaid, splitGuard],
    orders(g) {
      const a = g.mine[0];
      // visit each zone cell in order; skip zones already captured
      let target = null;
      for (let i = 0; i < 8; i++) {
        const w = i < 4 ? 0 : 1;
        if (g.down[w] || g.mem.searched.has(i)) continue;
        if (a.r === zoneCells[i].r && a.c === zoneCells[i].c) {
          g.mem.searched.add(i);
          continue;
        }
        target = zoneCells[i];
        break;
      }
      return [target ? toward(a, target) : 0, 0];
    },
  };
}
const strategies = {
  "turtle 6/6": { split: [6, 6], orders: () => [0, 0] },
  "raid 12 + decoy": raider(12, 0),
  "raid 8 + guard 4": raider(8, 4),
  "raid 6 + guard 6": raider(6, 6),
};
const N = +(process.argv[2] ?? 20000);
console.log("params", P);
for (const [name, s] of Object.entries(strategies)) {
  const tally = { victory: 0, defeat: 0, survived: 0 };
  let len = 0;
  for (let i = 0; i < N; i++) {
    const [o, t] = play(s);
    tally[o]++;
    len += t;
  }
  const pct = (k) => ((100 * tally[k]) / N).toFixed(1).padStart(5) + "%";
  console.log(
    `${name.padEnd(18)} win ${pct("victory")}  lose ${pct("defeat")}  survive ${pct("survived")}  avg turns ${(len / N).toFixed(1)}`,
  );
}
