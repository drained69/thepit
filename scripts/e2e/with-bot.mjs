// Runs the sparring bot against the local node and plays a full duel against it (scripts/e2e/bot.ts).
// Needs `npx hardhat node` and `npx hardhat deploy --network localhost` first.  Usage: npm run e2e:bot
/* global process */
import { spawn, spawnSync } from "node:child_process";

const env = { ...process.env, BOT_POLL_MS: process.env.BOT_POLL_MS ?? "1000" };
const bot = spawn("npx", ["hardhat", "run", "scripts/duel-bot.ts", "--network", "localhost"], {
  stdio: "ignore",
  detached: true,
  env,
});
let code = 1;
try {
  code =
    spawnSync("npx", ["hardhat", "run", "scripts/e2e/bot.ts", "--network", "localhost"], { stdio: "inherit", env })
      .status ?? 1;
} finally {
  process.kill(-bot.pid); // the bot and its child processes
}
process.exit(code);
