// End-to-end check against a running Hardhat node with the FHEVM mock, using the *frontend's own*
// contract bindings (the human-readable ABIs in frontend/src/chain.ts and duel.ts).
//   terminal 1: npx hardhat node
//   terminal 2: npx hardhat deploy --network localhost && npx hardhat run scripts/e2e/games.ts --network localhost
import { readFileSync } from "node:fs";
import { Contract, Interface, hexlify, type Signer } from "ethers";
import { deployments, ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin";

function frontendAbi(file: string, name: string): string[] {
  const src = readFileSync(`frontend/src/${file}`, "utf8");
  const m = src.match(new RegExp(`const ${name} = (\\[[\\s\\S]*?\\]);`));
  if (!m) throw new Error(`${name} not found in ${file}`);
  return Function(`return ${m[1]}`)() as string[];
}

/** Every frontend fragment must exist in the compiled ABI with the same selector and outputs. */
function checkBindings(label: string, fragments: string[], artifact: string) {
  const compiled = new Interface(JSON.parse(readFileSync(artifact, "utf8")).abi);
  const front = new Interface(fragments);
  front.forEachFunction((f) => {
    const c = compiled.getFunction(f.selector);
    if (!c) throw new Error(`${label}: ${f.format()} does not exist in the contract`);
    const outs = (x: typeof f) => x.outputs.map((o) => o.format("sighash")).join(",");
    if (outs(f) !== outs(c)) throw new Error(`${label}: ${f.name} returns (${outs(c)}), frontend expects (${outs(f)})`);
  });
  front.forEachEvent((e) => {
    if (!compiled.getEvent(e.topicHash)) throw new Error(`${label}: ${e.format()} is not emitted by the contract`);
  });
  console.log(`  ✓ ${label}: ${fragments.length} bindings match the compiled contract`);
}

let step = 0;
const ok = (m: string) => console.log(`  ${String(++step).padStart(2)}. ${m}`);
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`FAILED: ${msg}`);
}

async function main() {
  await fhevm.initializeCLIApi();
  const [alice, bob] = await ethers.getSigners();
  const pitAddr = (await deployments.get("ThePit")).address;
  const duelAddr = (await deployments.get("ThePitDuel")).address;
  const embAddr = (await deployments.get("Embers")).address;

  console.log("\nBindings");
  const PIT = frontendAbi("chain.ts", "PIT_ABI");
  const EMB = frontendAbi("chain.ts", "EMBERS_ABI");
  const DUEL = frontendAbi("duel.ts", "DUEL_ABI");
  checkBindings("frontend PIT_ABI → ThePit", PIT, "artifacts/contracts/ThePit.sol/ThePit.json");
  checkBindings("frontend EMBERS_ABI → Embers", EMB, "artifacts/contracts/Embers.sol/Embers.json");
  checkBindings("frontend DUEL_ABI → ThePitDuel", DUEL, "artifacts/contracts/ThePitDuel.sol/ThePitDuel.json");
  checkBindings(
    "frontend EMBERS_ABI (duel) → Embers",
    frontendAbi("duel.ts", "EMBERS_ABI"),
    "artifacts/contracts/Embers.sol/Embers.json",
  );

  const pit = (s: Signer) => new Contract(pitAddr, PIT, s);
  const emb = (s: Signer) => new Contract(embAddr, EMB, s);
  const duel = (s: Signer) => new Contract(duelAddr, DUEL, s);
  const u8 = (h: string, c: string, s: Signer & { address: string }) =>
    fhevm.userDecryptEuint(FhevmType.euint8, h, c, s as never).then(Number);
  const bal = async (s: Signer & { address: string }) =>
    Number(
      await fhevm.userDecryptEuint(
        FhevmType.euint64,
        await emb(s).confidentialBalanceOf(s.address),
        embAddr,
        s as never,
      ),
    );

  // ---------------------------------------------------------------------------------------------
  console.log("\nSolo game (as the frontend drives it)");
  for (const s of [alice, bob]) {
    if (!(await emb(s).hasClaimed(s.address))) await (await emb(s).claim()).wait();
  }
  const startBal = await bal(alice);
  ok(`faucet claimed, balance ${startBal}`);
  let e = await fhevm.createEncryptedInput(pitAddr, alice.address).add8(5).add8(2).add8(8).add8(4).encrypt();
  await (
    await pit(alice).startGame(
      1,
      hexlify(e.handles[0]),
      hexlify(e.handles[1]),
      hexlify(e.handles[2]),
      hexlify(e.handles[3]),
      hexlify(e.inputProof),
    )
  ).wait();
  const gid = await pit(alice).latestGameOf(alice.address);
  const mh: string[] = await pit(alice).myHandles(gid);
  assert((await u8(mh[0], pitAddr, alice)) === 5 && (await u8(mh[2], pitAddr, alice)) === 8, "own army decrypts");
  ok(`startGame #${gid}: army A at row 5 with strength 8, decrypted by the player only`);

  if (!(await emb(alice).isOperator(alice.address, pitAddr)))
    await (await emb(alice).setOperator(pitAddr, Math.floor(Date.now() / 1000) + 86400)).wait();
  e = await fhevm.createEncryptedInput(pitAddr, alice.address).add64(10).encrypt();
  await (await pit(alice).placeStake(gid, hexlify(e.handles[0]), hexlify(e.inputProof))).wait();
  const eh = await pit(alice).embersHandles(gid);
  assert(
    eh.staked && Number(await fhevm.userDecryptEuint(FhevmType.euint64, eh.stake, pitAddr, alice)) === 10,
    "stake 10",
  );
  ok("sealed stake of 10 embers");

  let turns = 0;
  let scouted = false;
  for (;;) {
    const sh: string[] = await pit(alice).statusHandles(gid);
    const st = await fhevm.publicDecrypt([...sh]);
    const flags = sh.map((h) => Boolean(st.clearValues[h as `0x${string}`]));
    const info = await pit(alice).gameInfo(gid);
    if (flags[0] || (flags[1] && flags[2]) || Number(info.turn) >= 30) break;
    const o = await fhevm
      .createEncryptedInput(pitAddr, alice.address)
      .add8(turns % 2 ? 1 : 0)
      .add8(0)
      .encrypt();
    await (
      await pit(alice).commitOrders(gid, hexlify(o.handles[0]), hexlify(o.handles[1]), hexlify(o.inputProof))
    ).wait();
    await (await pit(alice).resolve(gid)).wait();
    turns++;
    if (!scouted) {
      const vh: string[] = await pit(alice).viewHandles(gid);
      for (let f = 0; f < 4 && !scouted; f++) {
        if ((await u8(vh[f * 2], pitAddr, alice)) !== 31) {
          const pick = await fhevm.createEncryptedInput(pitAddr, alice.address).add8(f).encrypt();
          await (await pit(alice).scout(gid, hexlify(pick.handles[0]), hexlify(pick.inputProof))).wait();
          const intel = (await pit(alice).embersHandles(gid)).intel[f];
          const s = await u8(intel, pitAddr, alice);
          assert(s >= 0 && s <= 7, "scouted strength in 0..7");
          const when = await u8((await pit(alice).embersHandles(gid)).intelTurn[f], pitAddr, alice);
          assert(when === turns, "encrypted intel turn decrypts to this turn");
          ok(`turn ${turns}: foe ${f} in sight, scouted strength ${s} for 5 embers`);
          scouted = true;
        }
      }
    }
  }
  ok(`played ${turns} turns (2 transactions each)`);
  const sh: string[] = await pit(alice).statusHandles(gid);
  const proof = await fhevm.publicDecrypt([...sh]);
  const before = await bal(alice);
  await (await pit(alice).finish(gid, proof.abiEncodedClearValues, proof.decryptionProof)).wait();
  const info = await pit(alice).gameInfo(gid);
  const outcome = ["", "Victory", "Defeat", "Survived"][Number(info.outcome)];
  const paid = (await bal(alice)) - before;
  assert(paid === (outcome === "Victory" ? 30 : outcome === "Survived" ? 10 : 0), `payout ${paid} for ${outcome}`);
  ok(`finish proved "${outcome}" with the KMS signature; stake settled (+${paid})`);
  const rh: string[] = await pit(alice).revealHandles(gid);
  const pub = await fhevm.publicDecrypt([rh[12], rh[13]]);
  ok(
    `fog lifted: West throne publicly at row ${pub.clearValues[rh[12] as `0x${string}`]}, col ${pub.clearValues[rh[13] as `0x${string}`]}`,
  );
  const stats = await pit(alice).statsOf(alice.address);
  assert(Number(stats.finished) >= 1, "stats recorded");
  ok(
    `statsOf: ${stats.finished} finished, ${stats.victories} won; hallOfFame has ${(await pit(alice).hallOfFame()).length} entries`,
  );

  // ---------------------------------------------------------------------------------------------
  console.log("\nDuel (two wallets, as the frontend drives it)");
  e = await fhevm.createEncryptedInput(duelAddr, alice.address).add8(5).add8(0).add8(12).add8(0).encrypt();
  await (
    await duel(alice).createDuel(
      hexlify(e.handles[0]),
      hexlify(e.handles[1]),
      hexlify(e.handles[2]),
      hexlify(e.handles[3]),
      hexlify(e.inputProof),
    )
  ).wait();
  const did = await duel(alice).latestDuelOf(alice.address);
  ok(`alice opens duel #${did}`);

  // The open-duel screen: what the frontend's snapshot reads before anyone joins.
  const open: string[] = await duel(alice).statusHandles(did);
  const ZERO = "0x" + "0".repeat(64);
  ok(`open duel status handles: [${open.map((h) => (h === ZERO ? "unset" : "set")).join(", ")}]`);

  for (const s of [alice, bob]) {
    if (!(await emb(s).isOperator(s.address, duelAddr)))
      await (await emb(s).setOperator(duelAddr, Math.floor(Date.now() / 1000) + 86400)).wait();
  }
  e = await fhevm.createEncryptedInput(duelAddr, alice.address).add64(20).encrypt();
  await (await duel(alice).placeStake(did, hexlify(e.handles[0]), hexlify(e.inputProof))).wait();
  e = await fhevm.createEncryptedInput(duelAddr, bob.address).add8(0).add8(0).add8(3).add8(3).encrypt();
  await (
    await duel(bob).joinDuel(
      did,
      hexlify(e.handles[0]),
      hexlify(e.handles[1]),
      hexlify(e.handles[2]),
      hexlify(e.handles[3]),
      hexlify(e.inputProof),
    )
  ).wait();
  e = await fhevm.createEncryptedInput(duelAddr, bob.address).add64(30).encrypt();
  await (await duel(bob).placeStake(did, hexlify(e.handles[0]), hexlify(e.inputProof))).wait();
  ok("bob joins; both seal wagers (20 and 30)");

  const a0 = (await bal(alice)) + 0;
  const b0 = (await bal(bob)) + 0;
  // Alice marches her 12 north then west onto Bob's throne at (0,0); Bob holds.
  const plan = [1, 1, 1, 1, 1, 0, 0, 0];
  let t = 0;
  for (; t < plan.length; t++) {
    const st = await fhevm.publicDecrypt([...(await duel(alice).statusHandles(did))]);
    if (Object.values(st.clearValues).some(Boolean)) break;
    let o = await fhevm.createEncryptedInput(duelAddr, alice.address).add8(plan[t]).add8(0).encrypt();
    await (
      await duel(alice).commitOrders(did, hexlify(o.handles[0]), hexlify(o.handles[1]), hexlify(o.inputProof))
    ).wait();
    o = await fhevm.createEncryptedInput(duelAddr, bob.address).add8(0).add8(0).encrypt();
    await (
      await duel(bob).commitOrders(did, hexlify(o.handles[0]), hexlify(o.handles[1]), hexlify(o.inputProof))
    ).wait();
  }
  const di = await duel(alice).duelInfo(did);
  ok(`${t} sealed turns played; duelInfo turn ${di.turn}, status ${di.status}`);
  const ah: string[] = await duel(alice).sideHandles(did, 0);
  let refused = false;
  try {
    await u8(ah[0], duelAddr, bob);
  } catch {
    refused = true;
  }
  assert(refused, "bob must not decrypt alice's army");
  ok("bob is refused when decrypting alice's army");
  const dsh: string[] = await duel(alice).statusHandles(did);
  const dp = await fhevm.publicDecrypt([...dsh]);
  await (await duel(bob).finish(did, dp.abiEncodedClearValues, dp.decryptionProof)).wait();
  const end = await duel(alice).duelInfo(did);
  const res = ["", "alice wins", "bob wins", "draw"][Number(end.outcome)];
  const da = (await bal(alice)) - a0;
  const db = (await bal(bob)) - b0;
  ok(`finish proved: ${res}; embers alice ${da >= 0 ? "+" : ""}${da}, bob ${db >= 0 ? "+" : ""}${db}`);
  if (res === "alice wins") assert(da === 50 && db === 0, "winner takes both wagers");
  const rec = await duel(alice).recordOf(alice.address);
  ok(`recordOf(alice): ${rec.wins} wins, ${rec.losses} losses, ${rec.draws} draws`);
  console.log("\nEnd-to-end OK\n");
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
