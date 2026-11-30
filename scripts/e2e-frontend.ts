// Runs the frontend's real Sepolia clients (frontend/src/chain.ts, duel.ts) end to end against a local
// Hardhat node with the FHEVM mock. Hardhat's `fhevm` object implements the same API as Zama's browser
// relayer SDK, so it stands in for the SDK; everything else (contract calls, decryption requests, polling,
// result handling) is the shipped frontend code.
//   npx hardhat node   |   npx hardhat deploy --network localhost
//   npx hardhat run scripts/e2e-frontend.ts --network localhost
import { Contract, getAddress } from "ethers";
import { deployments, ethers, fhevm } from "hardhat";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { Cell, Snapshot } from "../frontend/src/types";

const nodeRequire = createRequire(__filename);

// Just the parts of the frontend clients this script drives (kept local so the Node type-check does not
// pull in the browser-only Zama SDK typings).
type Progress = (m: string) => void;
type Reveal = { outcome: string; payout?: number; foeHq: Cell[] };
interface Client {
  start(hq: Cell, s0: number, s1: number, difficulty: 0 | 1 | 2, p: Progress): Promise<Snapshot>;
  stake(amount: number, p: Progress): Promise<Snapshot>;
  play(o0: 0 | 1 | 2 | 3 | 4, o1: 0 | 1 | 2 | 3 | 4, p: Progress): Promise<Snapshot>;
  finish(p: Progress): Promise<Reveal>;
  wallet(p: Progress): Promise<{ balance: number; claimed: boolean }>;
  hall(p?: Progress): Promise<{ mine: { victories: number; defeats: number } }>;
}
interface DuelClient extends Client {
  duel: { id: number; side: number } | null;
  ended: boolean;
  inviteLink(): string;
}
interface SoloClient extends Client {
  resume(p: Progress): Promise<Snapshot | null>;
  delegate(friend: string, p: Progress): Promise<void>;
}
type Frontend = {
  DuelBackend: new (address: string, invite?: number) => DuelClient;
  SepoliaBackend: new (address: string, watching?: string) => SoloClient;
};

(globalThis as { location?: unknown }).location = { href: "http://localhost:5173/" };

const abi = (n: string) => JSON.parse(readFileSync(`artifacts/contracts/${n}.sol/${n}.json`, "utf8")).abi;
let step = 0;
const ok = (m: string) => console.log(`  ${String(++step).padStart(2)}. ${m}`);
const quiet = () => {};
function assert(c: unknown, m: string): asserts c {
  if (!c) throw new Error(`FAILED: ${m}`);
}

async function wire(
  b: object,
  signer: Awaited<ReturnType<typeof ethers.getSigners>>[number],
  main: string,
  mainAbi: string,
  field: string,
) {
  const emb = (await deployments.get("Embers")).address;
  const cfg = await fhevm.getCoprocessorConfig(main);
  Object.assign(b, {
    signer,
    user: getAddress(signer.address),
    [field]: new Contract(main, abi(mainAbi), signer),
    embers: new Contract(emb, abi("Embers"), signer),
    embersAddress: getAddress(emb),
    fhe: fhevm,
    sdk: { SepoliaConfig: { aclContractAddress: cfg.ACLAddress } },
  });
}

/** Bundle the shipped frontend clients (ES modules) to CommonJS so this Hardhat script can load them. */
function loadFrontend(): Frontend {
  const esbuild = nodeRequire(nodeRequire.resolve("esbuild", { paths: ["frontend"] }));
  const out = "cache/e2e-frontend.cjs";
  esbuild.buildSync({
    stdin: {
      contents: 'export * from "./src/duel"; export * from "./src/chain";',
      resolveDir: "frontend",
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["ethers", "@zama-fhe/relayer-sdk/web"],
    outfile: out,
    logLevel: "error",
  });
  return nodeRequire(resolve(out)) as Frontend;
}

async function main() {
  await fhevm.initializeCLIApi();
  const [, , alice, bob, carol] = await ethers.getSigners(); // fresh accounts, untouched by other scripts
  const duelAddr = (await deployments.get("ThePitDuel")).address;
  const pitAddr = (await deployments.get("ThePit")).address;
  const { DuelBackend, SepoliaBackend } = loadFrontend();

  console.log("\nDuel: frontend DuelBackend for both players");
  const A = new DuelBackend(duelAddr);
  await wire(A, alice, duelAddr, "ThePitDuel", "arena");
  let sa: Snapshot = await A.start({ r: 5, c: 0 }, 12, 0, 1, quiet);
  ok(`alice creates duel #${A.duel!.id}; open-duel snapshot loads (rival flag unset → not lost: ${!sa.down[0]})`);
  sa = await A.stake(20, quiet);
  assert(sa.stake === 20, "alice stake 20");
  ok(`alice seals a wager (snapshot stake ${sa.stake}); invite link ${A.inviteLink()}`);

  const B = new DuelBackend(duelAddr, A.duel!.id);
  await wire(B, bob, duelAddr, "ThePitDuel", "arena");
  let sb: Snapshot = await B.start({ r: 0, c: 0 }, 3, 3, 1, quiet);
  sb = await B.stake(30, quiet);
  ok(`bob joins from the invite as side ${B.duel!.side}, throne ${JSON.stringify(sb.hq)}, wager ${sb.stake}`);

  const plan = [1, 1, 1, 1, 1, 0, 0, 0];
  let t = 0;
  for (; t < plan.length && !sa.down[0] && !sa.lost; t++) {
    // Alice seals first and waits for Bob (polling, as in the browser); Bob seals once Alice's seal is
    // mined. The local mock cannot process two players' transactions submitted at the same instant.
    const pa = A.play(plan[t] as 0 | 1, 0, quiet);
    const arena = new Contract(duelAddr, abi("ThePitDuel"), bob);
    while (!(await arena.duelInfo(A.duel!.id)).committed[0]) await new Promise((r) => setTimeout(r, 200));
    sb = await B.play(0, 0, quiet);
    sa = await pa;
  }
  ok(`${t} sealed turns through play(); alice sees rival lost=${sa.down[0]}, bob lost=${sb.lost}`);
  assert(sa.down[0] && sb.lost, "bob's throne should have fallen");

  const before = await (A as unknown as { balance(p: () => void): Promise<number> }).balance(quiet);
  const ra = await A.finish(quiet);
  const after = await (A as unknown as { balance(p: () => void): Promise<number> }).balance(quiet);
  ok(`alice finish(): ${ra.outcome}, payout ${ra.payout}, rival throne revealed at ${JSON.stringify(ra.foeHq[0])}`);
  assert(ra.outcome === "Victory" && ra.payout === 50 && after - before === 50, "alice wins the 50 pot");

  sb = await B.play(0, 0, quiet); // duel already over: must not try to seal
  ok(`bob's next play() returns without sealing; ended=${B.ended}`);
  assert(B.ended, "bob sees the duel ended");
  const rb = await B.finish(quiet);
  ok(`bob finish() on an ended duel: ${rb.outcome}, payout ${rb.payout}`);
  assert(rb.outcome === "Defeat", "bob lost");
  const hb = await B.hall();
  ok(`bob's record: ${hb.mine.victories} won, ${hb.mine.defeats} lost`);

  console.log("\nSolo: frontend SepoliaBackend, plus a delegated spectator");
  const P = new SepoliaBackend(pitAddr);
  await wire(P, carol, pitAddr, "ThePit", "pit");
  let sp = await P.start({ r: 5, c: 3 } as Cell, 6, 6, 0, quiet);
  sp = await P.stake(10, quiet);
  ok(`carol starts an Easy game and stakes ${sp.stake}`);
  sp = await P.play(1, 0, quiet);
  ok(`one turn: army A at ${JSON.stringify({ r: sp.mine[0].r, c: sp.mine[0].c })}, turn ${sp.turn}`);
  await P.delegate(alice.address, quiet);
  const W = new SepoliaBackend(pitAddr, carol.address);
  await wire(W, alice, pitAddr, "ThePit", "pit");
  const sw = (await W.resume(quiet))!;
  assert(JSON.stringify(sw.mine) === JSON.stringify(sp.mine), "spectator sees carol's armies");
  ok(`alice spectates carol through ACL delegation and sees the same armies (${JSON.stringify(sw.mine)})`);
  const w = await P.wallet(quiet);
  ok(`carol's wallet: ${w.balance} embers, faucet claimed ${w.claimed}`);
  console.log("\nFrontend end-to-end OK\n");
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
