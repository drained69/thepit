import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import type { TransactionReceipt } from "ethers";
import { ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { Embers, Embers__factory, ThePitDuel, ThePitDuel__factory } from "../types";

// -------------------------------------------------------------------------------------------------
// Plaintext model of a duel turn (the contract must match it exactly: duels have no randomness)
// -------------------------------------------------------------------------------------------------

const SIZE = 6;
const DEAD = 31;
type Army = { r: number; c: number; s: number };
type Cell = { r: number; c: number };
type SideState = { armies: Army[]; hq: Cell; lost: boolean };

function move(a: Army, o: number): Army {
  const alive = a.r < SIZE;
  let { r, c } = a;
  if (alive && o === 1 && r > 0) r -= 1;
  if (o === 2 && r < SIZE - 1) r += 1;
  if (alive && o === 3 && c > 0) c -= 1;
  if (o === 4 && c < SIZE - 1) c += 1;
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

const occupies = (a: Army, p: Cell) => a.r === p.r && a.c === p.c && a.s > 0;
const sees = (me: Army[], f: Army) =>
  me.some((m) => f.r <= m.r + 1 && m.r <= f.r + 1 && f.c <= m.c + 1 && m.c <= f.c + 1);

function resolveModel(sides: SideState[], orders: number[][]) {
  const [A, B] = sides.map((s) => ({ ...s, armies: s.armies.map((a) => ({ ...a })) }));
  for (let m = 0; m < 2; m++) {
    A.armies[m] = move(A.armies[m], orders[0][m]);
    B.armies[m] = move(B.armies[m], orders[1][m]);
  }
  for (let m = 0; m < 2; m++) for (let k = 0; k < 2; k++) [A.armies[m], B.armies[k]] = battle(A.armies[m], B.armies[k]);
  const falls = (me: SideState, foe: SideState) =>
    foe.armies.some((f) => occupies(f, me.hq)) || (me.armies[0].r === DEAD && me.armies[1].r === DEAD);
  const aFalls = falls(A, B);
  const bFalls = falls(B, A);
  A.lost = A.lost || aFalls;
  B.lost = B.lost || bFalls;
  const view = (me: SideState, foe: SideState) =>
    foe.armies.map((f) => (sees(me.armies, f) ? { r: f.r, c: f.c } : { r: DEAD, c: DEAD }));
  return { sides: [A, B], views: [view(A, B), view(B, A)] };
}

// -------------------------------------------------------------------------------------------------

const HCU_CAP = 20_000_000;
const DEPTH_CAP = 5_000_000;
const TX_GAS_CAP = 16_777_216;
const costs: Record<string, { hcu: number; depth: number; gas: number; n: number }> = {};

function record(name: string, receipt: TransactionReceipt | null) {
  if (!receipt) throw new Error("no receipt");
  const info = fhevm.computeTransactionHCU(receipt);
  const row = (costs[name] ??= { hcu: 0, depth: 0, gas: 0, n: 0 });
  row.hcu = Math.max(row.hcu, info.globalHCU);
  row.depth = Math.max(row.depth, info.maxHCUDepth);
  row.gas = Math.max(row.gas, Number(receipt.gasUsed));
  row.n++;
  expect(info.globalHCU, `${name} HCU`).to.be.lessThan(HCU_CAP);
  expect(info.maxHCUDepth, `${name} depth`).to.be.lessThan(DEPTH_CAP);
  expect(Number(receipt.gasUsed), `${name} gas`).to.be.lessThan(TX_GAS_CAP);
}

const peek = async (h: string) => Number(await fhevm.debugger.decryptEuint(FhevmType.euint8, h));

describe("ThePitDuel", function () {
  let deployer: HardhatEthersSigner;
  let alice: HardhatEthersSigner; // side 0
  let bob: HardhatEthersSigner; // side 1
  let carol: HardhatEthersSigner; // outsider
  let duel: ThePitDuel;
  let addr: string;
  let embers: Embers;
  let embersAddr: string;

  before(async function () {
    [deployer, alice, bob, carol] = await ethers.getSigners();
  });

  beforeEach(async function () {
    if (!fhevm.isMock) this.skip();
    embers = (await ((await ethers.getContractFactory("Embers")) as Embers__factory).deploy(
      deployer.address,
    )) as Embers;
    embersAddr = await embers.getAddress();
    duel = (await ((await ethers.getContractFactory("ThePitDuel")) as ThePitDuel__factory).deploy(
      embersAddr,
    )) as ThePitDuel;
    addr = await duel.getAddress();
  });

  after(function () {
    if (!Object.keys(costs).length) return;
    console.log("\n  Duel per transaction: HCU (cap 20M / depth 5M) and gas (EIP-7825 cap 16,777,216)");
    for (const [k, v] of Object.entries(costs)) {
      console.log(
        `    ${k.padEnd(22)} HCU ${v.hcu.toLocaleString().padStart(11)}   depth ${v.depth.toLocaleString().padStart(10)}   gas ${v.gas.toLocaleString().padStart(10)}   (${v.n} tx)`,
      );
    }
  });

  async function create(who: HardhatEthersSigner, r: number, c: number, s0: number, s1: number) {
    const e = await fhevm.createEncryptedInput(addr, who.address).add8(r).add8(c).add8(s0).add8(s1).encrypt();
    record(
      "createDuel",
      await (
        await duel.connect(who).createDuel(e.handles[0], e.handles[1], e.handles[2], e.handles[3], e.inputProof)
      ).wait(),
    );
    return Number(await duel.latestDuelOf(who.address));
  }

  async function join(id: number, who: HardhatEthersSigner, r: number, c: number, s0: number, s1: number) {
    const e = await fhevm.createEncryptedInput(addr, who.address).add8(r).add8(c).add8(s0).add8(s1).encrypt();
    record(
      "joinDuel",
      await (
        await duel.connect(who).joinDuel(id, e.handles[0], e.handles[1], e.handles[2], e.handles[3], e.inputProof)
      ).wait(),
    );
  }

  async function commit(id: number, who: HardhatEthersSigner, o0: number, o1: number, label = "commitOrders") {
    const e = await fhevm.createEncryptedInput(addr, who.address).add8(o0).add8(o1).encrypt();
    record(label, await (await duel.connect(who).commitOrders(id, e.handles[0], e.handles[1], e.inputProof)).wait());
  }

  /** Both players seal; the second seal resolves the turn. */
  async function turn(id: number, oA: number[], oB: number[]) {
    await commit(id, alice, oA[0], oA[1], "commitOrders (1st)");
    await commit(id, bob, oB[0], oB[1], "commitOrders + resolve");
  }

  async function god(id: number): Promise<SideState[]> {
    const sh = await duel.statusHandles(id);
    const out: SideState[] = [];
    for (const side of [0, 1]) {
      const h = await duel.sideHandles(id, side);
      const armies: Army[] = [];
      for (let m = 0; m < 2; m++)
        armies.push({ r: await peek(h[m * 3]), c: await peek(h[m * 3 + 1]), s: await peek(h[m * 3 + 2]) });
      out.push({
        armies,
        hq: { r: await peek(h[6]), c: await peek(h[7]) },
        lost: await fhevm.debugger.decryptEbool(sh[side]),
      });
    }
    return out;
  }

  /** What a player sees of the opponent, through the real user-decryption flow. */
  async function viewOf(id: number, side: number, who: HardhatEthersSigner) {
    const h = await duel.viewHandles(id, side);
    const dec = (x: string) => fhevm.userDecryptEuint(FhevmType.euint8, x, addr, who).then(Number);
    return [
      { r: await dec(h[0]), c: await dec(h[1]) },
      { r: await dec(h[2]), c: await dec(h[3]) },
    ];
  }

  async function proof(id: number) {
    const sh = await duel.statusHandles(id);
    return fhevm.publicDecrypt([sh[0], sh[1]]);
  }

  async function finish(id: number) {
    const p = await proof(id);
    return duel.finish(id, p.abiEncodedClearValues, p.decryptionProof);
  }

  async function fund(who: HardhatEthersSigner) {
    await (await embers.connect(who).claim()).wait();
    const until = (await time.latest()) + 7200;
    await (await embers.connect(who).setOperator(addr, until)).wait();
  }

  async function stake(id: number, who: HardhatEthersSigner, amount: number) {
    const e = await fhevm.createEncryptedInput(addr, who.address).add64(amount).encrypt();
    await (await duel.connect(who).placeStake(id, e.handles[0], e.inputProof)).wait();
  }

  async function balance(who: HardhatEthersSigner) {
    const h = await embers.confidentialBalanceOf(who.address);
    return Number(await fhevm.userDecryptEuint(FhevmType.euint64, h, embersAddr, who));
  }

  // -----------------------------------------------------------------------------------------------

  it("lobby: thrones clamped to each half, armies on the throne, nothing seen yet", async function () {
    const id = await create(alice, 0, 9, 8, 4); // row 0 -> 3 (bottom half), col 9 -> 5
    let info = await duel.duelInfo(id);
    expect(info.status).to.eq(0n); // Open
    await join(id, bob, 5, 2, 6, 6); // row 5 -> 2 (top half)
    info = await duel.duelInfo(id);
    expect(info.status).to.eq(1n); // Active
    expect(info.players).to.deep.eq([alice.address, bob.address]);
    expect(info.deadline).to.be.greaterThan(BigInt(await time.latest()));

    const g = await god(id);
    expect(g[0].hq).to.deep.eq({ r: 3, c: 5 });
    expect(g[1].hq).to.deep.eq({ r: 2, c: 2 });
    expect(g[0].armies).to.deep.eq([
      { r: 3, c: 5, s: 8 },
      { r: 3, c: 5, s: 4 },
    ]);
    expect(await viewOf(id, 0, alice)).to.deep.eq([
      { r: DEAD, c: DEAD },
      { r: DEAD, c: DEAD },
    ]);
  });

  it("privacy: each player decrypts only their own side; the rival and outsiders see nothing", async function () {
    const id = await create(alice, 4, 1, 6, 6);
    await join(id, bob, 1, 4, 6, 6);
    const a = await duel.sideHandles(id, 0);
    const b = await duel.sideHandles(id, 1);
    expect(Number(await fhevm.userDecryptEuint(FhevmType.euint8, a[6], addr, alice))).to.eq(4);
    expect(Number(await fhevm.userDecryptEuint(FhevmType.euint8, b[6], addr, bob))).to.eq(1);
    for (const [h, who] of [
      [a[6], bob],
      [a[2], bob],
      [b[6], alice],
      [b[2], alice],
      [a[6], carol],
      [b[2], carol],
    ] as const) {
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, h, addr, who)).to.be.rejected;
    }
    // Before turn 1 every view is the public constant "unseen" (one shared trivial handle); after a
    // turn each view is a fresh ciphertext that only its owner can read.
    await turn(id, [1, 0], [2, 0]);
    const v = await duel.viewHandles(id, 1);
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, v[0], addr, alice)).to.be.rejected;
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, v[0], addr, carol)).to.be.rejected;
    expect(Number(await fhevm.userDecryptEuint(FhevmType.euint8, v[0], addr, bob))).to.be.oneOf([
      DEAD,
      0,
      1,
      2,
      3,
      4,
      5,
    ]);
  });

  it("lobby rules: no joining your own or a full duel, outsiders cannot act, one seal per turn", async function () {
    const id = await create(alice, 4, 1, 6, 6);
    const e = await fhevm.createEncryptedInput(addr, alice.address).add8(1).add8(1).add8(6).add8(6).encrypt();
    await expect(
      duel.connect(alice).joinDuel(id, e.handles[0], e.handles[1], e.handles[2], e.handles[3], e.inputProof),
    ).to.be.revertedWithCustomError(duel, "CannotJoinOwnDuel");
    await join(id, bob, 1, 4, 6, 6);
    const e2 = await fhevm.createEncryptedInput(addr, carol.address).add8(1).add8(1).add8(6).add8(6).encrypt();
    await expect(
      duel.connect(carol).joinDuel(id, e2.handles[0], e2.handles[1], e2.handles[2], e2.handles[3], e2.inputProof),
    ).to.be.revertedWithCustomError(duel, "WrongStatus");
    const o = await fhevm.createEncryptedInput(addr, carol.address).add8(1).add8(1).encrypt();
    await expect(
      duel.connect(carol).commitOrders(id, o.handles[0], o.handles[1], o.inputProof),
    ).to.be.revertedWithCustomError(duel, "NotInDuel");
    await commit(id, alice, 1, 1);
    await expect(commit(id, alice, 2, 2)).to.be.revertedWithCustomError(duel, "AlreadyCommitted");
    expect((await duel.duelInfo(id)).committed).to.deep.eq([true, false]);
  });

  it("matches the plaintext rules every turn, for both players' views (differential test)", async function () {
    this.timeout(0);
    let rng = 0xd0e1;
    const rand = (n: number) => ((rng = (rng * 1103515245 + 12345) & 0x7fffffff), rng % n);
    let fights = 0;
    let sightings = 0;
    for (let game = 0; game < 4; game++) {
      const id = await create(alice, 3 + rand(3), rand(6), [8, 12, 6, 7][game], [4, 0, 6, 5][game]);
      await join(id, bob, rand(3), rand(6), [6, 9, 12, 3][game], [6, 3, 0, 9][game]);
      for (let t = 0; t < 10; t++) {
        const before = await god(id);
        if (before[0].lost || before[1].lost) break;
        // Bias both sides toward each other so armies meet.
        const oA = [rand(2) ? 1 : rand(5), rand(5)];
        const oB = [rand(2) ? 2 : rand(5), rand(5)];
        await turn(id, oA, oB);
        const exp = resolveModel(before, [oA, oB]);
        const after = await god(id);
        for (const side of [0, 1]) {
          expect(after[side].armies, `game ${game} turn ${t} side ${side} armies`).to.deep.eq(exp.sides[side].armies);
          expect(after[side].lost, `game ${game} turn ${t} side ${side} lost`).to.eq(exp.sides[side].lost);
        }
        expect(await viewOf(id, 0, alice), `turn ${t} alice view`).to.deep.eq(exp.views[0]);
        expect(await viewOf(id, 1, bob), `turn ${t} bob view`).to.deep.eq(exp.views[1]);
        fights += before[0].armies.filter((a, m) => {
          const ma = move(a, oA[m]);
          return (
            ma.r !== DEAD &&
            before[1].armies.some((b, k) => {
              const mb = move(b, oB[k]);
              return mb.r === ma.r && mb.c === ma.c;
            })
          );
        }).length;
        sightings += [...exp.views[0], ...exp.views[1]].filter((v) => v.r !== DEAD).length;
      }
    }
    console.log(`      (covered ${fights} fights and ${sightings} sightings)`);
    expect(sightings).to.be.greaterThan(0);
  });

  /** Alice reads the map (mock debugger) and marches army 0 onto Bob's throne while Bob holds. */
  async function aliceStormsThrone(id: number) {
    for (let t = 0; t < 12; t++) {
      const g = await god(id);
      if (g[1].lost || g[0].lost) break;
      const a = g[0].armies[0];
      const tgt = g[1].hq;
      const o = a.r > tgt.r ? 1 : a.r < tgt.r ? 2 : a.c > tgt.c ? 3 : a.c < tgt.c ? 4 : 0;
      await turn(id, [o, 0], [0, 0]);
    }
  }

  it("throne capture: the proven winner takes both sealed stakes; records update", async function () {
    this.timeout(0);
    await fund(alice);
    await fund(bob);
    // Bob splits 6/6 and holds on his throne: Alice's 12 beats one army, then the other, then lands.
    const id = await create(alice, 5, 0, 12, 0);
    await stake(id, alice, 20);
    await join(id, bob, 0, 0, 3, 3);
    await stake(id, bob, 30);
    await aliceStormsThrone(id);
    expect((await god(id))[1].lost).to.eq(true);

    await expect(finish(id)).to.emit(duel, "DuelOver");
    const info = await duel.duelInfo(id);
    expect(info.outcome).to.eq(1n); // Side0Wins
    expect(info.reason).to.eq(1n); // Throne
    expect(await balance(alice)).to.eq(100 - 20 + 50);
    expect(await balance(bob)).to.eq(100 - 30);
    expect((await duel.recordOf(alice.address)).wins).to.eq(1n);
    expect((await duel.recordOf(bob.address)).losses).to.eq(1n);

    // The fog lifts: Bob's throne is now public.
    const b = await duel.sideHandles(id, 1);
    const pub = await fhevm.publicDecrypt([b[6], b[7]]);
    expect(Object.values(pub.clearValues).map(Number)).to.deep.eq([0, 0]);
  });

  it("a player who already lost cannot steal a forfeit win by waiting out the clock", async function () {
    this.timeout(0);
    const id = await create(alice, 5, 0, 12, 0);
    await join(id, bob, 0, 0, 3, 3);
    await aliceStormsThrone(id);
    // Bob (lost) seals orders and waits; Alice, who has won, does not play on.
    await commit(id, bob, 0, 0);
    await time.increase(16 * 60);
    const p = await proof(id);
    await expect(duel.claimTimeout(id, p.abiEncodedClearValues, p.decryptionProof)).to.be.revertedWithCustomError(
      duel,
      "UseFinish",
    );
    await (await finish(id)).wait();
    expect((await duel.duelInfo(id)).outcome).to.eq(1n);
  });

  it("timeouts: a player who stops sealing orders forfeits; nobody sealing is a draw", async function () {
    const id = await create(alice, 4, 1, 6, 6);
    await join(id, bob, 1, 4, 6, 6);
    await commit(id, alice, 0, 0);
    let p = await proof(id);
    await expect(duel.claimTimeout(id, p.abiEncodedClearValues, p.decryptionProof)).to.be.revertedWithCustomError(
      duel,
      "DeadlineNotPassed",
    );
    await time.increase(16 * 60);
    await (await duel.connect(carol).claimTimeout(id, p.abiEncodedClearValues, p.decryptionProof)).wait();
    let info = await duel.duelInfo(id);
    expect([info.outcome, info.reason]).to.deep.eq([1n, 3n]); // Side0Wins by Forfeit

    const id2 = await create(alice, 4, 1, 6, 6);
    await join(id2, bob, 1, 4, 6, 6);
    await time.increase(16 * 60);
    p = await proof(id2);
    await (await duel.claimTimeout(id2, p.abiEncodedClearValues, p.decryptionProof)).wait();
    info = await duel.duelInfo(id2);
    expect([info.outcome, info.reason]).to.deep.eq([3n, 3n]); // Draw by Forfeit
  });

  it("turn limit: a draw refunds both stakes, and no orders after turn 30", async function () {
    this.timeout(0);
    await fund(alice);
    await fund(bob);
    const id = await create(alice, 5, 0, 6, 6);
    await stake(id, alice, 10);
    await join(id, bob, 0, 5, 6, 6);
    await stake(id, bob, 15);
    await expect(finish(id)).to.be.revertedWithCustomError(duel, "NotOver");
    for (let t = 0; t < 30; t++) await turn(id, [0, 0], [0, 0]);
    await expect(commit(id, alice, 0, 0)).to.be.revertedWithCustomError(duel, "TurnLimitReached");
    await (await finish(id)).wait();
    const info = await duel.duelInfo(id);
    expect([info.outcome, info.reason]).to.deep.eq([3n, 2n]); // Draw by TurnLimit
    expect(await balance(alice)).to.eq(100);
    expect(await balance(bob)).to.eq(100);
    expect((await duel.recordOf(alice.address)).draws).to.eq(1n);
  });

  it("one-sided wager: if only the loser staked, the winner still receives it", async function () {
    this.timeout(0);
    await fund(bob);
    const id = await create(alice, 5, 0, 12, 0);
    await join(id, bob, 0, 0, 3, 3);
    await stake(id, bob, 30);
    await aliceStormsThrone(id);
    await (await finish(id)).wait();
    expect((await duel.duelInfo(id)).outcome).to.eq(1n);
    expect(await embers.confidentialBalanceOf(alice.address)).to.not.eq(ethers.ZeroHash);
    expect(await balance(alice)).to.eq(30);
    expect(await balance(bob)).to.eq(70);
  });

  it("cancel: only the creator, only while open, and the stake comes back", async function () {
    await fund(alice);
    const id = await create(alice, 4, 1, 6, 6);
    await stake(id, alice, 25);
    expect(await balance(alice)).to.eq(75);
    await expect(duel.connect(bob).cancelDuel(id)).to.be.revertedWithCustomError(duel, "NotInDuel");
    await (await duel.connect(alice).cancelDuel(id)).wait();
    expect(await balance(alice)).to.eq(100);
    expect((await duel.duelInfo(id)).status).to.eq(3n); // Cancelled
    const e = await fhevm.createEncryptedInput(addr, bob.address).add8(1).add8(1).add8(6).add8(6).encrypt();
    await expect(
      duel.connect(bob).joinDuel(id, e.handles[0], e.handles[1], e.handles[2], e.handles[3], e.inputProof),
    ).to.be.revertedWithCustomError(duel, "WrongStatus");
  });

  it("stakes: hidden from the rival, once per player, only before the first orders", async function () {
    await fund(alice);
    await fund(bob);
    const id = await create(alice, 4, 1, 6, 6);
    await stake(id, alice, 40);
    await expect(stake(id, alice, 5)).to.be.revertedWithCustomError(duel, "AlreadyStaked");
    await join(id, bob, 1, 4, 6, 6);
    const h = await duel.stakeHandle(id, 0);
    expect(Number(await fhevm.userDecryptEuint(FhevmType.euint64, h, addr, alice))).to.eq(40);
    await expect(fhevm.userDecryptEuint(FhevmType.euint64, h, addr, bob)).to.be.rejected;
    await commit(id, bob, 0, 0);
    await expect(stake(id, bob, 10)).to.be.revertedWithCustomError(duel, "WrongStatus");
  });
});
