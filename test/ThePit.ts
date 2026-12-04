import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import type { TransactionReceipt } from "ethers";
import { ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { Embers, Embers__factory, ThePit, ThePit__factory } from "../types";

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
/** EIP-7825 (Fusaka, live on Sepolia): no transaction may use more than 2^24 gas. */
const TX_GAS_CAP = 16_777_216;
const hcu: Record<string, { max: number; maxDepth: number; n: number; gas: number }> = {};

function recordHCU(name: string, receipt: TransactionReceipt | null) {
  if (!receipt) throw new Error("no receipt");
  const info = fhevm.computeTransactionHCU(receipt);
  const row = (hcu[name] ??= { max: 0, maxDepth: 0, n: 0, gas: 0 });
  row.gas = Math.max(row.gas, Number(receipt.gasUsed));
  expect(Number(receipt.gasUsed), `${name} gas`).to.be.lessThan(TX_GAS_CAP);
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
  let deployer: HardhatEthersSigner;
  let pit: ThePit;
  let pitAddress: string;
  let embers: Embers;
  let embersAddress: string;

  before(async function () {
    [deployer, player, stranger] = await ethers.getSigners();
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn("ThePit tests need the FHEVM mock (hardhat network)");
      this.skip();
    }
    const ef = (await ethers.getContractFactory("Embers")) as Embers__factory;
    embers = (await ef.deploy(deployer.address)) as Embers;
    embersAddress = await embers.getAddress();
    const factory = (await ethers.getContractFactory("ThePit")) as ThePit__factory;
    pit = (await factory.deploy(embersAddress)) as ThePit;
    pitAddress = await pit.getAddress();
    await (await embers.mint(pitAddress, 1_000_000)).wait();
  });

  after(function () {
    if (Object.keys(hcu).length) {
      console.log("\n  Per transaction: HCU (cap 20,000,000 / depth 5,000,000) and gas (EIP-7825 cap 16,777,216)");
      for (const [k, v] of Object.entries(hcu)) {
        console.log(
          `    ${k.padEnd(14)} max ${v.max.toLocaleString().padStart(11)}   depth ${v.maxDepth.toLocaleString().padStart(10)}   gas ${v.gas.toLocaleString().padStart(10)}   (${v.n} tx)`,
        );
      }
    }
  });

  async function start(hqR: number, hqC: number, s0: number, s1: number, who = player, difficulty = 1) {
    const enc = await fhevm
      .createEncryptedInput(pitAddress, who.address)
      .add8(hqR)
      .add8(hqC)
      .add8(s0)
      .add8(s1)
      .encrypt();
    const tx = await pit
      .connect(who)
      .startGame(difficulty, enc.handles[0], enc.handles[1], enc.handles[2], enc.handles[3], enc.inputProof);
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

  it("the House spawns in its 3x3 zones: thrones anywhere in them, real guards, legal strengths", async function () {
    const cells = new Set<string>();
    for (let i = 0; i < 8; i++) {
      const g = await godView(await start(5, 3, 6, 6));
      expect(g.foeHq[0].r).to.be.within(0, 2);
      expect(g.foeHq[0].c).to.be.within(0, 2);
      expect(g.foeHq[1].r).to.be.within(0, 2);
      expect(g.foeHq[1].c).to.be.within(3, 5);
      cells.add(`${g.foeHq[0].r},${g.foeHq[0].c}`);
      g.foes.forEach((f, i) => {
        expect(f.r).to.be.within(0, 1);
        expect(f.c).to.be.within(i < 2 ? 0 : 2, i < 2 ? 3 : 5);
        if (i % 2 === 1) expect(f.s, "guards are always real").to.be.within(3, 6);
        else expect(f.s).to.be.within(0, 7);
      });
      g.aggression.forEach((a) => expect(a).to.be.within(1, 2));
    }
    // With 9 possible cells, 8 games should not all land in the old 2x2 corner.
    expect([...cells].some((c) => c.includes("2"))).to.eq(true);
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

  // -----------------------------------------------------------------------------------------------
  // Embers (ERC-7984): confidential stake, payout and paid scouting
  // -----------------------------------------------------------------------------------------------

  async function balanceOf(who: HardhatEthersSigner) {
    const h = await embers.confidentialBalanceOf(who.address);
    if (h === ethers.ZeroHash) return 0;
    return Number(await fhevm.userDecryptEuint(FhevmType.euint64, h, embersAddress, who));
  }

  async function fund(who = player) {
    await (await embers.connect(who).claim()).wait();
    const until = (await ethers.provider.getBlock("latest"))!.timestamp + 3600;
    await (await embers.connect(who).setOperator(pitAddress, until)).wait();
  }

  async function placeStake(id: number, amount: number) {
    const enc = await fhevm.createEncryptedInput(pitAddress, player.address).add64(amount).encrypt();
    const tx = await pit.connect(player).placeStake(id, enc.handles[0], enc.inputProof);
    recordHCU("placeStake", await tx.wait());
  }

  async function scoutFoe(id: number, foe: number) {
    const enc = await fhevm.createEncryptedInput(pitAddress, player.address).add8(foe).encrypt();
    return pit.connect(player).scout(id, enc.handles[0], enc.inputProof);
  }

  async function stakeOf(id: number) {
    const e = await pit.embersHandles(id);
    return Number(await fhevm.userDecryptEuint(FhevmType.euint64, e.stake, pitAddress, player));
  }

  it("Embers: faucet once, balances are encrypted and private", async function () {
    await fund();
    expect(await balanceOf(player)).to.eq(100);
    await expect(embers.connect(player).claim()).to.be.revertedWithCustomError(embers, "AlreadyClaimed");
    const h = await embers.confidentialBalanceOf(player.address);
    await expect(fhevm.userDecryptEuint(FhevmType.euint64, h, embersAddress, stranger)).to.be.rejected;
    expect(await embers.decimals()).to.eq(0n);
  });

  it("stake: encrypted, clamped to MAX_STAKE, only once and only before turn 1", async function () {
    await fund();
    const id = await start(5, 2, 6, 6);
    await placeStake(id, 80); // clamped to 50
    expect(await stakeOf(id)).to.eq(50);
    expect(await balanceOf(player)).to.eq(50);
    await expect(placeStake(id, 10)).to.be.revertedWithCustomError(pit, "AlreadyStaked");

    const id2 = await start(5, 2, 6, 6);
    await orders(id2, 0, 0);
    await resolve(id2);
    await expect(placeStake(id2, 10)).to.be.revertedWithCustomError(pit, "WrongPhase");
  });

  it("stake: without enough embers the transfer moves 0 (no revert, no stake)", async function () {
    await fund();
    const id = await start(5, 2, 6, 6);
    // Spend down to 30, then try to stake 40.
    const enc = await fhevm.createEncryptedInput(embersAddress, player.address).add64(70).encrypt();
    await (
      await embers
        .connect(player)
        ["confidentialTransfer(address,bytes32,bytes)"](stranger.address, enc.handles[0], enc.inputProof)
    ).wait();
    await placeStake(id, 40);
    expect(await stakeOf(id)).to.eq(0);
    expect(await balanceOf(player)).to.eq(30);
  });

  it("stake pays out by outcome: Victory 3x, Survived 1x, Defeat 0", async function () {
    this.timeout(0);
    await fund();
    const seen = new Set<bigint>();
    for (let game = 0; game < 6 && seen.size < 2; game++) {
      const id = await start(5, 2, 12, 0);
      await placeStake(id, 10);
      const before = await balanceOf(player);
      for (let turn = 0; turn < MAX_TURNS; turn++) {
        const g = await godView(id);
        if (g.lost || (g.down[0] && g.down[1])) break;
        const t = g.down[0] ? g.foeHq[1] : g.foeHq[0];
        const a = g.mine[0];
        const o = a.r === DEAD ? 0 : a.r > t.r ? 1 : a.r < t.r ? 2 : a.c > t.c ? 3 : a.c < t.c ? 4 : 0;
        await orders(id, o, 0);
        await resolve(id);
      }
      await (await finishWithProof(id)).wait();
      const outcome = (await pit.gameInfo(id)).outcome;
      const mult = outcome === 1n ? 3 : outcome === 3n ? 1 : 0;
      expect(await balanceOf(player), `outcome ${outcome}`).to.eq(before + 10 * mult);
      seen.add(outcome);
    }
    console.log(
      `      (payouts checked for outcomes ${[...seen].map((o) => ["", "Victory", "Defeat", "Survived"][Number(o)]).join(", ")})`,
    );
  });

  it("scout: pay 5 embers to learn a visible foe's true strength; unseen foes are free and stay UNKNOWN", async function () {
    this.timeout(0);
    await fund();
    let id = await start(3, 1, 6, 6);
    const intel = async (f: number) =>
      Number(
        await fhevm.userDecryptEuint(FhevmType.euint8, (await pit.embersHandles(id)).intel[f], pitAddress, player),
      );
    const intelTurn = async (f: number) =>
      Number(
        await fhevm.userDecryptEuint(FhevmType.euint8, (await pit.embersHandles(id)).intelTurn[f], pitAddress, player),
      );

    // Before anything is in sight: scouting costs nothing and reveals nothing.
    let tx = await scoutFoe(id, 0);
    recordHCU("scout", await tx.wait());
    expect(await intel(0)).to.eq(255);
    expect(await balanceOf(player)).to.eq(100);

    // March north until some foe is in sight. A random game can end before that (a warlord takes the throne
    // first), so try a few fresh games rather than skip.
    let target = -1;
    for (let attempt = 0; attempt < 6 && target < 0; attempt++) {
      if (attempt > 0) id = await start(3, 1, 6, 6);
      for (let turn = 0; turn < 12 && target < 0; turn++) {
        await orders(id, 1, 1);
        await resolve(id);
        const v = (await playerView(id)).view;
        target = v.findIndex((p) => p.r !== DEAD);
        if ((await godView(id)).lost) break;
      }
    }
    expect(target, "no foe came into sight in six random games").to.be.gte(0);

    tx = await scoutFoe(id, target);
    recordHCU("scout", await tx.wait());
    const truth = (await godView(id)).foes[target].s;
    expect(await intel(target)).to.eq(truth);
    expect(await intelTurn(target)).to.eq(Number((await pit.gameInfo(id)).turn));
    expect(await balanceOf(player)).to.eq(95);
    // The other foes' intel is untouched, and an out-of-range pick scouts nothing and costs nothing.
    for (const f of [0, 1, 2, 3].filter((f) => f !== target)) expect(await intel(f)).to.eq(255);
    await (await scoutFoe(id, 9)).wait();
    expect(await balanceOf(player)).to.eq(95);
    expect(await intel(target)).to.eq(truth);
  });

  it("scout: the chosen foe is encrypted on-chain, and nobody else can read the intel", async function () {
    await fund();
    const id = await start(3, 1, 6, 6);
    const tx = await scoutFoe(id, 2);
    const receipt = await tx.wait();
    // The calldata carries only an encrypted handle, never the plain index.
    const parsed = pit.interface.parseTransaction({ data: tx.data });
    expect(parsed!.args[1]).to.match(/^0x[0-9a-f]{64}$/);
    const ev = receipt!.logs.map((l) => pit.interface.parseLog(l)).find((e) => e?.name === "Scouted");
    expect(ev!.args.length).to.eq(2); // gameId and turn only
    const h = (await pit.embersHandles(id)).intel[2];
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, h, pitAddress, stranger)).to.be.rejected;
  });

  it("scout without approving the pit as operator reverts", async function () {
    await (await embers.connect(player).claim()).wait();
    const id = await start(5, 2, 6, 6);
    await expect(scoutFoe(id, 0)).to.be.revertedWithCustomError(embers, "ERC7984UnauthorizedSpender");
  });

  // -----------------------------------------------------------------------------------------------
  // Spectator mode: delegated user decryption through Zama's ACL (no contract changes needed)
  // -----------------------------------------------------------------------------------------------

  it("spectator: a delegated friend sees exactly your view, never the House", async function () {
    const id = await start(4, 3, 7, 5);
    const mh = await pit.myHandles(id);
    const rh = await pit.revealHandles(id);

    const { publicKey, privateKey } = fhevm.generateKeypair();
    const startTs = Math.floor(Date.now() / 1000);
    const eip = fhevm.createDelegatedUserDecryptEIP712(publicKey, [pitAddress], player.address, startTs, 1);
    const sig = await stranger.signTypedData(
      eip.domain,
      { DelegatedUserDecryptRequestVerification: [...eip.types.DelegatedUserDecryptRequestVerification] },
      eip.message,
    );
    const watch = (h: string) =>
      fhevm.delegatedUserDecrypt(
        [{ handle: h, contractAddress: pitAddress }],
        privateKey,
        publicKey,
        sig,
        [pitAddress],
        player.address,
        stranger.address,
        startTs,
        1,
      );

    await expect(watch(mh[2])).to.be.rejected; // no delegation yet

    const { ACLAddress } = await fhevm.getCoprocessorConfig(pitAddress);
    const acl = await ethers.getContractAt(
      ["function delegateForUserDecryption(address delegate, address contractAddress, uint64 expirationDate)"],
      ACLAddress,
    );
    const expiry = (await ethers.provider.getBlock("latest"))!.timestamp + 2 * 3600;
    await (
      await acl.connect(player).getFunction("delegateForUserDecryption")(stranger.address, pitAddress, expiry)
    ).wait();

    const res = await watch(mh[2]);
    expect(Number(Object.values(res)[0])).to.eq(7); // army A strength, as the player sees it
    await expect(watch(rh[12])).to.be.rejected; // the House stays sealed for spectators too
  });

  // -----------------------------------------------------------------------------------------------
  // Difficulty and Hall of Fame
  // -----------------------------------------------------------------------------------------------

  it("difficulty sets the warlords' temper: Easy 0-1, Normal 1-2, Hard 2-3; out of range reverts", async function () {
    for (const d of [0, 1, 2]) {
      for (let i = 0; i < 3; i++) {
        const id = await start(5, 2, 6, 6, player, d);
        expect(await pit.difficultyOf(id)).to.eq(BigInt(d));
        (await godView(id)).aggression.forEach((a) => expect(a).to.be.within(d, d + 1));
      }
    }
    const enc = await fhevm.createEncryptedInput(pitAddress, player.address).add8(5).add8(2).add8(6).add8(6).encrypt();
    await expect(
      pit.connect(player).startGame(3, enc.handles[0], enc.handles[1], enc.handles[2], enc.handles[3], enc.inputProof),
    ).to.be.revertedWithCustomError(pit, "BadDifficulty");
  });

  /** The cheating general: reads the hidden map (mock only) and marches army 0 at each throne. */
  async function playOut(id: number) {
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const g = await godView(id);
      if (g.lost || (g.down[0] && g.down[1])) break;
      const t = g.down[0] ? g.foeHq[1] : g.foeHq[0];
      const a = g.mine[0];
      const o = a.r === DEAD ? 0 : a.r > t.r ? 1 : a.r < t.r ? 2 : a.c > t.c ? 3 : a.c < t.c ? 4 : 0;
      await orders(id, o, 0);
      await resolve(id);
    }
    await (await finishWithProof(id)).wait();
    return pit.gameInfo(id);
  }

  it("Hall of Fame: stats for every proven outcome, victories ranked hardest first then fastest", async function () {
    this.timeout(0);
    const wins: { turns: number; difficulty: number }[] = [];
    let finished = 0;
    let defeats = 0;
    for (let game = 0; game < 8 && wins.length < 3; game++) {
      const d = game % 3;
      const id = await start(5, 2, 12, 0, player, d);
      const info = await playOut(id);
      finished++;
      if (info.outcome === 1n) wins.push({ turns: Number(info.turn), difficulty: d });
      if (info.outcome === 2n) defeats++;
    }
    const st = await pit.statsOf(player.address);
    expect(st.finished).to.eq(BigInt(finished));
    expect(st.victories).to.eq(BigInt(wins.length));
    expect(st.defeats).to.eq(BigInt(defeats));
    if (wins.length) expect(st.bestVictoryTurns).to.eq(BigInt(Math.min(...wins.map((w) => w.turns))));

    const hall = await pit.hallOfFame();
    expect(hall.length).to.eq(wins.length);
    for (let i = 1; i < hall.length; i++) {
      const [a, b] = [hall[i - 1], hall[i]];
      const ordered = a.difficulty > b.difficulty || (a.difficulty === b.difficulty && a.turns <= b.turns);
      expect(ordered, `hall order at ${i}`).to.eq(true);
    }
    hall.forEach((r) => expect(r.player).to.eq(player.address));
    console.log(`      (${finished} games, ${wins.length} victories on the board)`);
  });

  async function finishWithProof(id: number) {
    const sh = await pit.statusHandles(id);
    const res = await fhevm.publicDecrypt([sh[0], sh[1], sh[2]]);
    return pit.finish(id, res.abiEncodedClearValues, res.decryptionProof);
  }
});
