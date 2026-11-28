import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import { deployments, ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { Embers, ThePit } from "../types";

// Smoke test against the real Zama coprocessor on Sepolia:
//   npx hardhat deploy --network sepolia
//   npx hardhat test test/ThePitSepolia.ts --network sepolia
// It plays one full turn with real encryption, user decryption and public decryption.
describe("ThePitSepolia", function () {
  let player: HardhatEthersSigner;
  let pit: ThePit;
  let address: string;
  let embers: Embers;
  let embersAddress: string;
  let step = 0;
  const progress = (m: string) => console.log(`    ${++step}. ${m}`);

  before(async function () {
    if (fhevm.isMock) {
      console.warn("ThePitSepolia only runs on Sepolia (--network sepolia)");
      this.skip();
    }
    try {
      address = (await deployments.get("ThePit")).address;
    } catch (e) {
      (e as Error).message += ". Run 'npx hardhat deploy --network sepolia' first";
      throw e;
    }
    pit = (await ethers.getContractAt("ThePit", address)) as unknown as ThePit;
    embersAddress = (await deployments.get("Embers")).address;
    embers = (await ethers.getContractAt("Embers", embersAddress)) as unknown as Embers;
    [player] = await ethers.getSigners();
  });

  it("plays one encrypted turn end to end", async function () {
    this.timeout(15 * 60_000);
    const dec = (h: string) => fhevm.userDecryptEuint(FhevmType.euint8, h, address, player).then(Number);

    progress("Encrypting throne (5,2) and strengths 8/4…");
    const enc = await fhevm.createEncryptedInput(address, player.address).add8(5).add8(2).add8(8).add8(4).encrypt();
    progress("startGame…");
    let rc = await (
      await pit.startGame(1, enc.handles[0], enc.handles[1], enc.handles[2], enc.handles[3], enc.inputProof)
    ).wait();
    progress(`  gas ${rc!.gasUsed}`);
    const id = await pit.latestGameOf(player.address);

    let mh = await pit.myHandles(id);
    progress("Decrypting your army A and throne…");
    expect(await dec(mh[0])).to.eq(5);
    expect(await dec(mh[1])).to.eq(2);
    expect(await dec(mh[2])).to.eq(8);
    expect(await dec(mh[6])).to.eq(5);

    progress("Embers: faucet (once), approve ThePit as ERC-7984 operator, stake 10 sealed…");
    if (!(await embers.hasClaimed(player.address))) await (await embers.claim()).wait();
    const until = (await ethers.provider.getBlock("latest"))!.timestamp + 3600;
    await (await embers.setOperator(address, until)).wait();
    const st = await fhevm.createEncryptedInput(address, player.address).add64(10).encrypt();
    await (await pit.placeStake(id, st.handles[0], st.inputProof)).wait();
    const e = await pit.embersHandles(id);
    expect(await fhevm.userDecryptEuint(FhevmType.euint64, e.stake, address, player)).to.eq(10n);

    progress("commitOrders: A north, B hold…");
    const o = await fhevm.createEncryptedInput(address, player.address).add8(1).add8(0).encrypt();
    rc = await (await pit.commitOrders(id, o.handles[0], o.handles[1], o.inputProof)).wait();
    progress(`  gas ${rc!.gasUsed}`);
    progress("resolve…");
    rc = await (await pit.resolve(id)).wait();
    progress(`  gas ${rc!.gasUsed}`);

    mh = await pit.myHandles(id);
    const r = await dec(mh[0]);
    progress(`Army A is now at row ${r} (31 = fell in battle)`);
    expect([4, 31]).to.include(r);

    progress("Public-decrypting the status flags…");
    const sh = await pit.statusHandles(id);
    const pub = await fhevm.publicDecrypt([sh[0], sh[1], sh[2]]);
    progress(`  status ${JSON.stringify(Object.values(pub.clearValues))}`);
    expect(Object.keys(pub.clearValues)).to.have.length(3);

    progress("The House stays sealed: decrypting a warlord throne must fail…");
    const rh = await pit.revealHandles(id);
    await expect(dec(rh[12])).to.be.rejected;
  });
});
