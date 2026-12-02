import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import { deployments, ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { ThePitDuel } from "../types";

// One real duel turn on Sepolia between PRIVATE_KEY and PRIVATE_KEY_2 (both need Sepolia ETH):
//   npx hardhat deploy --network sepolia
//   npx hardhat test test/ThePitDuelSepolia.ts --network sepolia
const LIVE_ARENA = "0x39c2E98423fd961B13950967c425927bA0ea120f";

describe("ThePitDuelSepolia", function () {
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;
  let duel: ThePitDuel;
  let address: string;
  let step = 0;
  const progress = (m: string) => console.log(`    ${++step}. ${m}`);

  before(async function () {
    if (fhevm.isMock) {
      console.warn("ThePitDuelSepolia only runs on Sepolia (--network sepolia)");
      this.skip();
    }
    // Your own deployment if this checkout has one, otherwise the live arena.
    address = process.env.DUEL_ADDRESS ?? (await deployments.getOrNull("ThePitDuel"))?.address ?? LIVE_ARENA;
    duel = (await ethers.getContractAt("ThePitDuel", address)) as unknown as ThePitDuel;
    [alice, bob] = await ethers.getSigners();
    if (!bob) {
      console.warn("The duel smoke test needs a second account: npx hardhat vars set PRIVATE_KEY_2 (and fund it)");
      this.skip();
    }
    if ((await ethers.provider.getBalance(bob.address)) === 0n) {
      console.warn(`Fund the second account ${bob.address} with Sepolia ETH to run the duel smoke test`);
      this.skip();
    }
  });

  it("two players: sealed orders, one resolution, private views", async function () {
    this.timeout(20 * 60_000);
    const enc = async (who: HardhatEthersSigner, v: number[]) => {
      const b = fhevm.createEncryptedInput(address, who.address);
      v.forEach((x) => b.add8(x));
      return b.encrypt();
    };

    progress("Alice opens a duel (throne C6, armies 8/4)…");
    let e = await enc(alice, [5, 2, 8, 4]);
    const created = await (
      await duel.connect(alice).createDuel(e.handles[0], e.handles[1], e.handles[2], e.handles[3], e.inputProof)
    ).wait();
    // The id comes from the receipt: a load-balanced public RPC can still answer reads from a block before it.
    const id = created!.logs.map((l) => duel.interface.parseLog(l)).find((l) => l?.name === "DuelCreated")!.args
      .duelId as bigint;

    progress(`Bob joins duel #${id} (throne C1, armies 6/6)…`);
    e = await enc(bob, [0, 2, 6, 6]);
    await (
      await duel.connect(bob).joinDuel(id, e.handles[0], e.handles[1], e.handles[2], e.handles[3], e.inputProof)
    ).wait();

    progress("Both seal orders; Bob's seal resolves the turn…");
    e = await enc(alice, [1, 0]);
    await (await duel.connect(alice).commitOrders(id, e.handles[0], e.handles[1], e.inputProof)).wait();
    e = await enc(bob, [2, 0]);
    const rc = await (await duel.connect(bob).commitOrders(id, e.handles[0], e.handles[1], e.inputProof)).wait();
    progress(`  resolve gas ${rc!.gasUsed}`);
    const resolved = rc!.logs.map((l) => duel.interface.parseLog(l)).find((l) => l?.name === "TurnResolved");
    expect(resolved?.args.turn).to.eq(1n);
    for (let i = 0; i < 30 && (await duel.duelInfo(id)).turn !== 1n; i++) await new Promise((r) => setTimeout(r, 2000));

    progress("Each player decrypts their own army; the rival cannot…");
    const a = await duel.sideHandles(id, 0);
    expect(Number(await fhevm.userDecryptEuint(FhevmType.euint8, a[0], address, alice))).to.eq(4);
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, a[0], address, bob)).to.be.rejected;
  });
});
