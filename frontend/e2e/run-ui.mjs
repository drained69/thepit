// Builds the UI against a local FHEVM node (VITE_FHEVM=local), serves it, and plays it end to end in Chromium.
// Needs `npx hardhat node` and `npx hardhat deploy --network localhost` running/done in the repo root.
/* global process, fetch, setTimeout */
import { execSync, spawn, spawnSync } from "node:child_process";

execSync("npx vite build --outDir dist-local --emptyOutDir", {
  stdio: "inherit",
  env: { ...process.env, VITE_FHEVM: "local" },
});
const server = spawn("npx", ["vite", "preview", "--outDir", "dist-local", "--port", "4173", "--strictPort"], {
  stdio: "ignore",
  detached: true,
});
let code = 1;
try {
  for (let i = 0; i < 60; i++) {
    try {
      await fetch("http://localhost:4173/");
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  code = spawnSync("node", ["e2e/ui-e2e.mjs"], { stdio: "inherit" }).status ?? 1;
} finally {
  process.kill(-server.pid); // the whole preview process group
}
process.exit(code);
