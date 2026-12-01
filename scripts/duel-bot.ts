// ThePit sparring bot: keeps a duel open so anyone (a judge testing alone) can play a real duel, joins other
// open duels, and plays its turns automatically. It plays fair: it only ever decrypts its own side and what its
// own armies can see, exactly like a human player.
//
//   npx hardhat vars set PRIVATE_KEY_2          # the bot's wallet (fund it with a little Sepolia ETH)
//   npx hardhat run scripts/duel-bot.ts --network sepolia
//
// Env: BOT_POLL_MS (default 15000), BOT_MAX_DUELS (stop after this many finished duels, default unlimited),
//      BOT_OPEN (set to 0 to only join others' duels, never open one), BOT_RUN_MINUTES (exit after this long, so a
//      scheduled CI job can hand over to the next one), DUEL_ADDRESS (defaults to the live arena on Sepolia).
import { Contract, ZeroHash } from "ethers";
import { deployments, ethers, fhevm, network } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin";

const POLL = Number(process.env.BOT_POLL_MS ?? 15000);
const MAX_DUELS = Number(process.env.BOT_MAX_DUELS ?? Infinity);
const OPEN = (process.env.BOT_OPEN ?? "1") !== "0";
const STOP_AT = Date.now() + Number(process.env.BOT_RUN_MINUTES ?? Infinity) * 60_000;
const DEAD = 31;
const LIVE_ARENA = "0x39c2E98423fd961B13950967c425927bA0ea120f";
const Status = { Open: 0, Active: 1, Over: 2, Cancelled: 3 };

type Cell = { r: number; c: number };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (m: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);
const R = (n: number) => Math.floor(Math.random() * n);
const toward = (a: Cell, t: Cell) => (a.r > t.r ? 1 : a.r < t.r ? 2 : a.c > t.c ? 3 : a.c < t.c ? 4 : 0);

async function main() {
  await fhevm.initializeCLIApi();
  const signers = await ethers.getSigners();
  const bot = signers.length > 1 ? signers[1] : signers[0];
  // The arena: DUEL_ADDRESS, else this machine's deployment, else the live ThePit arena on Sepolia.
  const address =
    process.env.DUEL_ADDRESS ??
    (await deployments.getOrNull("ThePitDuel"))?.address ??
    (network.name === "sepolia" ? LIVE_ARENA : undefined);
  if (!address) throw new Error("No ThePitDuel deployment: deploy first or set DUEL_ADDRESS");
  const arena = (await ethers.getContractAt("ThePitDuel", address, bot)) as unknown as Contract;
  log(`ThePit sparring bot ${bot.address} on duel arena ${address}`);

  const u8 = (h: string) => fhevm.userDecryptEuint(FhevmType.euint8, h, address, bot).then(Number);
  const enc8 = async (...v: number[]) => {
    const b = fhevm.createEncryptedInput(address, bot.address);
    v.forEach((x) => b.add8(x));
    return b.encrypt();
  };
  const statusProof = async (id: bigint) => {
    const sh: string[] = await arena.statusHandles(id);
    if (sh.some((h) => h === ZeroHash)) return null;
    return fhevm.publicDecrypt([...sh]);
  };

  let finished = 0;
  let current: bigint | null = null;
  let target: Cell | null = null;

  while (Date.now() < STOP_AT) {
    try {
      if (current === null) {
        const mine = await arena.latestDuelOf(bot.address);
        if (mine !== 0n && Number((await arena.duelInfo(mine)).status) <= Status.Active) current = mine;
      }

      if (current === null) {
        // Join someone else's open duel if there is one, else keep one of our own open.
        const count = Number(await arena.duelCount());
        let joined = false;
        for (let id = count; id > Math.max(0, count - 30) && !joined; id--) {
          const info = await arena.duelInfo(id);
          if (Number(info.status) !== Status.Open || info.players[0] === bot.address) continue;
          log(`joining open duel #${id} from ${info.players[0]}`);
          const e = await enc8(R(3), R(6), 6, 6);
          await (await arena.joinDuel(id, e.handles[0], e.handles[1], e.handles[2], e.handles[3], e.inputProof)).wait();
          current = BigInt(id);
          joined = true;
        }
        if (!joined && OPEN) {
          log("opening a duel for anyone to join (find it under “Join an open duel”)");
          const split = [
            [6, 6],
            [8, 4],
            [12, 0],
          ][R(3)];
          const e = await enc8(3 + R(3), R(6), split[0], split[1]);
          await (await arena.createDuel(e.handles[0], e.handles[1], e.handles[2], e.handles[3], e.inputProof)).wait();
          current = await arena.latestDuelOf(bot.address);
        }
        target = null;
      }

      if (current !== null) {
        const info = await arena.duelInfo(current);
        const status = Number(info.status);
        const side = info.players[0] === bot.address ? 0 : 1;
        const foe = 1 - side;

        if (status >= Status.Over) {
          log(`duel #${current} is over (outcome ${info.outcome}, reason ${info.reason})`);
          finished++;
          current = null;
          if (finished >= MAX_DUELS) return;
        } else if (status === Status.Active) {
          // Finish as soon as a throne has fallen (or at the turn limit).
          const proof = await statusProof(current);
          const flags = proof ? Object.values(proof.clearValues).map(Boolean) : [false, false];
          if (proof && (flags.some(Boolean) || Number(info.turn) >= 30)) {
            log(`duel #${current}: finishing (lost flags ${flags})`);
            await (await arena.finish(current, proof.abiEncodedClearValues, proof.decryptionProof)).wait();
            continue;
          }
          // Deadlines are enforced with block time: judge them by the chain's clock.
          const now = Number((await ethers.provider.getBlock("latest"))!.timestamp);
          const late = now > Number(info.deadline);
          if (late && info.committed[side] && !info.committed[foe] && proof) {
            log(`duel #${current}: rival missed the deadline, claiming the timeout`);
            await (await arena.claimTimeout(current, proof.abiEncodedClearValues, proof.decryptionProof)).wait();
            continue;
          }
          // Seal right after the rival does (their turn then resolves at once); seal anyway near the deadline.
          const nearDeadline = Number(info.deadline) - now < 120;
          if (!info.committed[side] && (info.committed[foe] || nearDeadline)) {
            const h: string[] = await arena.sideHandles(current, side);
            const v: string[] = await arena.viewHandles(current, side);
            const mine = [0, 1].map(async (m) => ({
              r: await u8(h[m * 3]),
              c: await u8(h[m * 3 + 1]),
              s: await u8(h[m * 3 + 2]),
            }));
            const [a, b] = await Promise.all(mine);
            const hq = { r: await u8(h[6]), c: await u8(h[7]) };
            const seen = [
              { r: await u8(v[0]), c: await u8(v[1]) },
              { r: await u8(v[2]), c: await u8(v[3]) },
            ].filter((x) => x.r !== DEAD);

            // Army A raids: hit a visible enemy if strong, else sweep the rival's half. Army B guards the throne.
            let oA = 0;
            if (a.r !== DEAD) {
              const prey = seen.find(() => a.s >= 6);
              if (prey) oA = toward(a, prey);
              else {
                const rows = side === 0 ? [0, 1, 2] : [3, 4, 5];
                if (!target || (a.r === target.r && a.c === target.c)) target = { r: rows[R(3)], c: R(6) };
                oA = toward(a, target);
              }
            }
            const threat = seen.find((e) => Math.abs(e.r - hq.r) <= 1 && Math.abs(e.c - hq.c) <= 1);
            const oB = b.r === DEAD ? 0 : threat && b.s >= 6 ? toward(b, threat) : toward(b, hq);

            const e = await enc8(oA, oB);
            await (await arena.commitOrders(current, e.handles[0], e.handles[1], e.inputProof)).wait();
            log(
              `duel #${current} turn ${info.turn}: sealed orders (rival had ${info.committed[foe] ? "" : "not "}sealed)`,
            );
          }
        }
      }
    } catch (err) {
      log(`error: ${(err as Error).message.slice(0, 200)}`);
    }
    await sleep(POLL);
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
