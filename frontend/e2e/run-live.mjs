// Serves the normal (Sepolia) build and runs the live smoke test against it. Run with NODE_USE_ENV_PROXY=1 behind a proxy.
/* global process, fetch, setTimeout */
import { spawn, spawnSync } from "node:child_process";

const server = spawn("npx", ["vite", "preview", "--port", "4180", "--strictPort"], { stdio: "ignore", detached: true });
let code = 1;
try {
  for (let i = 0; i < 60; i++) {
    try {
      await fetch("http://localhost:4180/");
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  code = spawnSync("node", ["e2e/live-sepolia.mjs"], { stdio: "inherit" }).status ?? 1;
} finally {
  process.kill(-server.pid);
}
process.exit(code);
