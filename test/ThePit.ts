import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import type { TransactionReceipt } from "ethers";
import { ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { ThePit, ThePit__factory } from "../types";

// -------------------------------------------------------------------------------------------------
// Plaintext model of the rules (the contract must match it exactly, turn after turn)
// -------------------------------------------------------------------------------------------------

const SIZE = 6;
const DEAD = 31;
const MAX_TURNS = 30;

type Army = { r: number; c: number; s: number };
type State = {
  mine: Army[];
  foes: Army[];
  hq: { r: number; c: number };
  foeHq: { r: number; c: number }[];
  aggression: number[];
  lost: boolean;
  down: boolean[];
};

function moveMine(a: Army, order: number): Army {
  const alive = a.r < SIZE;
  let { r, c } = a;
  if (alive && order === 1 && r > 0) r -= 1;
  if (order === 2 && r < SIZE - 1) r += 1;
  if (alive && order === 3 && c > 0) c -= 1;
  if (order === 4 && c < SIZE - 1) c += 1;
  return { ...a, r, c };
}

function battle(m: Army, f: Army): [Army, Army] {
  if (!(m.r === f.r && m.c === f.c)) return [m, f];
  const mWins = m.s > f.s;
  const fWins = f.s > m.s;
  const nm = { ...m, s: mWins ? m.s - f.s : 0 };
  const nf = { ...f, s: fWins ? f.s - m.s : 0 };
  if (!mWins) Object.assign(nm, { r: DEAD, c: DEAD });
  if (!fWins) Object.assign(nf, { r: DEAD, c: DEAD });
  return [nm, nf];
}

function occupies(a: Army, r: number, c: number) {
  return a.r === r && a.c === c && a.s > 0;
}

/** resolve(): battles, thrones, vision. Returns the new state and the expected view. */
function resolveModel(st: State): { st: State; view: { r: number; c: number }[] } {
  const mine = st.mine.map((a) => ({ ...a }));
  const foes = st.foes.map((a) => ({ ...a }));
  for (let m = 0; m < 2; m++) {
    for (let f = 0; f < 4; f++) {
      [mine[m], foes[f]] = battle(mine[m], foes[f]);
    }
  }
  let lost = st.lost || foes.some((f) => occupies(f, st.hq.r, st.hq.c));
  lost = lost || (mine[0].r === DEAD && mine[1].r === DEAD);
  const down = [...st.down];
  for (let w = 0; w < 2; w++) {
    const hit = mine.some((m) => occupies(m, st.foeHq[w].r, st.foeHq[w].c));
    down[w] = down[w] || hit;
    if (down[w]) {
      for (const k of [0, 1]) foes[w * 2 + k] = { r: DEAD, c: DEAD, s: 0 };
    }
  }
  const view = foes.map((f) => {
    const seen = mine.some((m) => f.r <= m.r + 1 && m.r <= f.r + 1 && f.c <= m.c + 1 && m.c <= f.c + 1);
    return seen ? { r: f.r, c: f.c } : { r: DEAD, c: DEAD };
  });
  return { st: { ...st, mine, foes, lost, down }, view };
}

// -------------------------------------------------------------------------------------------------
// Helpers
// -------------------------------------------------------------------------------------------------

const HCU_CAP = 20_000_000;
const DEPTH_CAP = 5_000_000;
const hcu: Record<string, { max: number; maxDepth: number; n: number }> = {};

function recordHCU(name: string, receipt: TransactionReceipt | null) {
  if (!receipt) throw new Error("no receipt");
  const info = fhevm.computeTransactionHCU(receipt);
  const row = (hcu[name] ??= { max: 0, maxDepth: 0, n: 0 });
  row.max = Math.max(row.max, info.globalHCU);
  row.maxDepth = Math.max(row.maxDepth, info.maxHCUDepth);
  row.n++;
  expect(info.globalHCU, `${name} HCU`).to.be.lessThan(HCU_CAP);
  expect(info.maxHCUDepth, `${name} HCU depth`).to.be.lessThan(DEPTH_CAP);
}

const peek = async (h: string) => Number(await fhevm.debugger.decryptEuint(FhevmType.euint8, h));
const peekBool = async (h: string) => fhevm.debugger.decryptEbool(h);

describe("ThePit", function () {
  let player: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;
  let pit: ThePit;
  let pitAddress: string;

  before(async function () {
    [, player, stranger] = await ethers.getSigners();
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn("ThePit tests need the FHEVM mock (hardhat network)");
      this.skip();
    }
    const factory = (await ethers.getContractFactory("ThePit")) as ThePit__factory;
    pit = (await factory.deploy()) as ThePit;
    pitAddress = await pit.getAddress();
  });

  after(function () {
    if (Object.keys(hcu).length) {
      console.log("\n  HCU per transaction (cap 20,000,000 total / 5,000,000 depth)");
      for (const [k, v] of Object.entries(hcu)) {
        console.log(
          `    ${k.padEnd(14)} max ${v.max.toLocaleString().padStart(11)}   depth ${v.maxDepth.toLocaleString().padStart(10)}   (${v.n} tx)`,
        );
      }
    }
  });

  async function start(hqR: number, hqC: number, s0: number, s1: number, who = player) {
    const enc = await fhevm
      .createEncryptedInput(pitAddress, who.address)
      .add8(hqR)
      .add8(hqC)
      .add8(s0)
      .add8(s1)
      .encrypt();
    const tx = await pit
      .connect(who)
      .startGame(enc.handles[0], enc.handles[1], enc.handles[2], enc.handles[3], enc.inputProof);
    recordHCU("startGame", await tx.wait());
    return Number(await pit.latestGameOf(who.address));
  }

  async function orders(id: number, o0: number, o1: number) {
    const enc = await fhevm.createEncryptedInput(pitAddress, player.address).add8(o0).add8(o1).encrypt();
    const tx = await pit.connect(player).commitOrders(id, enc.handles[0], enc.handles[1], enc.inputProof);
    recordHCU("commitOrders", await tx.wait());
  }

  async function resolve(id: number) {
    const tx = await pit.connect(player).resolve(id);
    recordHCU("resolve", await tx.wait());
  }

  /** What the player legitimately sees, through the real user-decryption flow. */
  async function playerView(id: number) {
    const mh = await pit.myHandles(id);
    const vh = await pit.viewHandles(id);
    const dec = (h: string) => fhevm.userDecryptEuint(FhevmType.euint8, h, pitAddress, player).then(Number);
    const mine = [];
    for (let m = 0; m < 2; m++)
      mine.push({ r: await dec(mh[m * 3]), c: await dec(mh[m * 3 + 1]), s: await dec(mh[m * 3 + 2]) });
    const hq = { r: await dec(mh[6]), c: await dec(mh[7]) };
    const view = [];
    for (let f = 0; f < 4; f++) view.push({ r: await dec(vh[f * 2]), c: await dec(vh[f * 2 + 1]) });
    return { mine, hq, view };
  }

  /** The full hidden state, read with the mock debugger (impossible on a real network). */
  async function godView(id: number): Promise<State> {
    const mh = await pit.myHandles(id);
    const rh = await pit.revealHandles(id);
    const sh = await pit.statusHandles(id);
    const mine: Army[] = [];
    for (let m = 0; m < 2; m++)
      mine.push({ r: await peek(mh[m * 3]), c: await peek(mh[m * 3 + 1]), s: await peek(mh[m * 3 + 2]) });
    const foes: Army[] = [];
    for (let f = 0; f < 4; f++)
      foes.push({ r: await peek(rh[f * 3]), c: await peek(rh[f * 3 + 1]), s: await peek(rh[f * 3 + 2]) });
    return {
      mine,
      foes,
      hq: { r: await peek(mh[6]), c: await peek(mh[7]) },
      foeHq: [
        { r: await peek(rh[12]), c: await peek(rh[13]) },
        { r: await peek(rh[14]), c: await peek(rh[15]) },
      ],
      aggression: [await peek(rh[16]), await peek(rh[17])],
      lost: await peekBool(sh[0]),
      down: [await peekBool(sh[1]), await peekBool(sh[2])],
    };
  }

  // -----------------------------------------------------------------------------------------------

  it("starts a game: throne is clamped to your half, armies start on it", async function () {
    const id = await start(0, 9, 7, 5); // row 0 -> 3, col 9 -> 5
    const v = await playerView(id);
    expect(v.hq).to.deep.eq({ r: 3, c: 5 });
    expect(v.mine).to.deep.eq([
      { r: 3, c: 5, s: 7 },
      { r: 3, c: 5, s: 5 },
    ]);
    expect(v.view.every((p) => p.r === DEAD && p.c === DEAD)).to.eq(true);
    const info = await pit.gameInfo(id);
    expect(info.player).to.eq(player.address);
    expect(info.turn).to.eq(0n);
  });

  it("a decoy is allowed; strengths over budget become 6 / 6", async function () {
    const decoy = await start(4, 2, 12, 0);
    expect((await playerView(decoy)).mine.map((a) => a.s)).to.deep.eq([12, 0]);
    const greedy = await start(4, 2, 10, 9);
    expect((await playerView(greedy)).mine.map((a) => a.s)).to.deep.eq([6, 6]);
  });

  it("the House spawns inside its corners with legal strengths", async function () {
    for (let i = 0; i < 4; i++) {
      const g = await godView(await start(5, 3, 6, 6));
      expect(g.foeHq[0].r).to.be.within(0, 1);
      expect(g.foeHq[0].c).to.be.within(0, 1);
      expect(g.foeHq[1].r).to.be.within(0, 1);
      expect(g.foeHq[1].c).to.be.within(4, 5);
      g.foes.forEach((f, i) => {
        expect(f.r).to.be.within(0, 1);
        expect(f.c).to.be.within(i < 2 ? 0 : 2, i < 2 ? 3 : 5);
        expect(f.s).to.be.within(0, 7);
      });
      g.aggression.forEach((a) => expect(a).to.be.within(1, 2));
    }
  });

  it("nobody but the contract can read the House: not the player, not a stranger", async function () {
    const id = await start(5, 0, 6, 6);
    const rh = await pit.revealHandles(id);
    for (const h of [rh[0], rh[2], rh[12], rh[16]]) {
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, h, pitAddress, player)).to.be.rejected;
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, h, pitAddress, stranger)).to.be.rejected;
    }
    // ...and a stranger cannot read your armies either.
    const mh = await pit.myHandles(id);
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, mh[0], pitAddress, stranger)).to.be.rejected;
  });

  it("orders move your armies one cell and never off the board", async function () {
    const id = await start(5, 0, 6, 6); // both at (5,0), bottom-left corner
    await orders(id, 4, 2); // east ; south (blocked by edge)
    await resolve(id);
    let v = await playerView(id);
    expect(v.mine[0]).to.include({ r: 5, c: 1 });
    expect(v.mine[1]).to.include({ r: 5, c: 0 });
    await orders(id, 1, 3); // north ; west (blocked)
    await resolve(id);
    v = await playerView(id);
    expect(v.mine[0]).to.include({ r: 4, c: 1 });
    expect(v.mine[1]).to.include({ r: 5, c: 0 });
    await orders(id, 9, 0); // garbage order and hold both hold
    await resolve(id);
    v = await playerView(id);
    expect(v.mine[0]).to.include({ r: 4, c: 1 });
    expect(v.mine[1]).to.include({ r: 5, c: 0 });
  });

  it("enforces turn order and ownership", async function () {
    const id = await start(5, 0, 6, 6);
    await expect(pit.connect(player).resolve(id)).to.be.revertedWithCustomError(pit, "WrongPhase");
    const enc = await fhevm.createEncryptedInput(pitAddress, stranger.address).add8(1).add8(1).encrypt();
    await expect(
      pit.connect(stranger).commitOrders(id, enc.handles[0], enc.handles[1], enc.inputProof),
    ).to.be.revertedWithCustomError(pit, "NotPlayer");
    await orders(id, 1, 1);
    const enc2 = await fhevm.createEncryptedInput(pitAddress, player.address).add8(1).add8(1).encrypt();
    await expect(
      pit.connect(player).commitOrders(id, enc2.handles[0], enc2.handles[1], enc2.inputProof),
    ).to.be.revertedWithCustomError(pit, "WrongPhase");
  });

  it("matches the plaintext rules turn after turn (differential test, random games)", async function () {
    this.timeout(0);
    let rng = 0x5eed;
    const rand = (n: number) => ((rng = (rng * 1103515245 + 12345) & 0x7fffffff), rng % n);
    let battles = 0;
    let sightings = 0;

    for (let game = 0; game < 4; game++) {
      const id = await start(3 + rand(3), rand(6), [12, 9, 6][game % 3], [0, 3, 6][game % 3]);
      for (let turn = 0; turn < 12; turn++) {
        const before = await godView(id);
        if (before.lost || (before.down[0] && before.down[1])) break;

        // Your moves are deterministic. Steer toward the throne zones so fights happen.
        const o = [rand(5), rand(2) ? 1 : rand(5)];
        await orders(id, o[0], o[1]);
        const mid = await godView(id);
        expect(mid.mine[0]).to.deep.eq(moveMine(before.mine[0], o[0]));
        expect(mid.mine[1]).to.deep.eq(moveMine(before.mine[1], o[1]));

        // Warlord moves are encrypted-random: check they are legal (one orthogonal step, on board).
        mid.foes.forEach((f, i) => {
          const b = before.foes[i];
          expect(f.s).to.eq(b.s);
          if (b.r === DEAD) return expect(f).to.deep.eq(b);
          expect(Math.abs(f.r - b.r) + Math.abs(f.c - b.c)).to.be.at.most(1);
          expect(f.r).to.be.within(0, SIZE - 1);
          expect(f.c).to.be.within(0, SIZE - 1);
        });

        // Resolution is deterministic given the post-move state.
        await resolve(id);
        const after = await godView(id);
        const exp = resolveModel(mid);
        expect(after.mine, `turn ${turn} mine`).to.deep.eq(exp.st.mine);
        expect(after.foes, `turn ${turn} foes`).to.deep.eq(exp.st.foes);
        expect(after.lost).to.eq(exp.st.lost);
        expect(after.down).to.deep.eq(exp.st.down);
        const pv = await playerView(id);
        expect(pv.view, `turn ${turn} view`).to.deep.eq(exp.view);

        battles += mid.mine.filter((m) => mid.foes.some((f) => f.r === m.r && f.c === m.c && m.r !== DEAD)).length;
        sightings += exp.view.filter((p) => p.r !== DEAD).length;
      }
    }
    console.log(`      (covered ${battles} battles and ${sightings} sightings)`);
  });

  it("plays to the end, proves the outcome with a KMS-signed decryption, then lifts the fog", async function () {
    this.timeout(0);
    // A cheating general: reads the hidden map with the mock debugger and marches army 0 (strength 12)
    // to each throne. Battles on the way can still kill it, so the outcome may be either.
    const id = await start(5, 2, 12, 0);
    await expect(finishWithProof(id)).to.be.revertedWithCustomError(pit, "NotOver");

    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const g = await godView(id);
      if (g.lost || (g.down[0] && g.down[1])) break;
      const target = g.down[0] ? g.foeHq[1] : g.foeHq[0];
      const a = g.mine[0];
      let o = 0;
      if (a.r !== DEAD) o = a.r > target.r ? 1 : a.r < target.r ? 2 : a.c > target.c ? 3 : a.c < target.c ? 4 : 0;
      await orders(id, o, 0);
      await resolve(id);
    }

    const g = await godView(id);
    const expected = g.lost ? 2n : g.down[0] && g.down[1] ? 1n : 3n;
    await expect(finishWithProof(id)).to.emit(pit, "GameOver");
    const info = await pit.gameInfo(id);
    expect(info.outcome).to.eq(expected);
    expect(info.phase).to.eq(2n); // Over

    // The fog lifts: the House's secrets are now publicly decryptable and match the hidden state.
    const rh = await pit.revealHandles(id);
    const pub = await fhevm.publicDecrypt([rh[12], rh[13], rh[14], rh[15]]);
    expect(Object.values(pub.clearValues).map(Number)).to.deep.eq([
      g.foeHq[0].r,
      g.foeHq[0].c,
      g.foeHq[1].r,
      g.foeHq[1].c,
    ]);
    console.log(`      (outcome ${["", "Victory", "Defeat", "Survived"][Number(expected)]} on turn ${info.turn})`);
  });

  it("rejects a forged outcome", async function () {
    const id = await start(5, 2, 6, 6);
    const sh = await pit.statusHandles(id);
    const real = await fhevm.publicDecrypt([sh[0], sh[1], sh[2]]);
    const forged = ethers.AbiCoder.defaultAbiCoder().encode(["bool", "bool", "bool"], [false, true, true]);
    await expect(pit.finish(id, forged, real.decryptionProof)).to.be.reverted;
  });

  async function finishWithProof(id: number) {
    const sh = await pit.statusHandles(id);
    const res = await fhevm.publicDecrypt([sh[0], sh[1], sh[2]]);
    return pit.finish(id, res.abiEncodedClearValues, res.decryptionProof);
  }
});
