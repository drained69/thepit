// The sparring bot end to end: with scripts/duel-bot.ts running against the same local node (as signer #1),
// a player finds the bot's duel through the lobby, joins it and plays it to a proven result.
//   npx hardhat run scripts/duel-bot.ts --network localhost   (in another terminal)
//   npx hardhat run scripts/e2e-bot.ts --network localhost
import { deployments, ethers, fhevm } from "hardhat";
import { assert, loadFrontend, ok, quiet, wire } from "./lib/e2e";

async function main() {
  await fhevm.initializeCLIApi();
  const duelAddr = (await deployments.get("ThePitDuel")).address;
  const { DuelBackend } = loadFrontend();
  // Needs scripts/duel-bot.ts running against the same node (it plays as signer #1).
  console.log("\nSparring bot: lobby → join → full duel against the bot");
  const [, botSigner, , , , dave] = await ethers.getSigners();
  const D = new DuelBackend(duelAddr);
  await wire(D, dave, duelAddr, "ThePitDuel", "arena");
  let open: { id: number; creator: string }[] = [];
  for (let i = 0; i < 60 && !open.some((d) => d.creator === botSigner.address); i++) {
    open = await D.openDuels();
    if (!open.length) await new Promise((r) => setTimeout(r, 1000));
  }
  const botDuel = open.find((d) => d.creator === botSigner.address);
  assert(botDuel, "the bot keeps a duel open in the lobby");
  ok(`lobby lists duel #${botDuel.id} opened by the bot`);
  const J = new DuelBackend(duelAddr, botDuel.id);
  await wire(J, dave, duelAddr, "ThePitDuel", "arena");
  let sj = await J.start({ r: 0, c: 2 }, 8, 4, 1, quiet);
  ok(`dave joins it from the lobby link, throne ${JSON.stringify(sj.hq)}`);
  let turns = 0;
  while (!J.ended && !sj.lost && !sj.down[0] && turns < 30) {
    sj = await J.play(turns % 3 === 2 ? 3 : 2, 0, quiet); // march south toward the bot's half
    turns++;
  }
  ok(`${turns} turns played against the bot (dave lost=${sj.lost}, bot lost=${sj.down[0]})`);
  const r = await J.finish(quiet);
  ok(`result proven on-chain: ${r.outcome}`);

  console.log("\nBot end-to-end OK\n");
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
