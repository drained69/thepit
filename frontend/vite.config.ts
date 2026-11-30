import { defineConfig } from "vite";

export default defineConfig({
  // GitHub Pages serves a project site under /<repo>/; set VITE_BASE=/<repo>/ when building for it.
  base: process.env.VITE_BASE ?? "/",
  // The relayer SDK ships its own WASM; let Vite serve it as-is instead of pre-bundling it.
  optimizeDeps: { exclude: ["@zama-fhe/relayer-sdk", "@fhevm/mock-utils"] },
  // Local-node builds (VITE_FHEVM=local) bundle Zama's mock, which imports the SDK's Node entry; the web entry
  // exports the same classes.
  resolve:
    process.env.VITE_FHEVM === "local" ? { alias: { "@zama-fhe/relayer-sdk/node": "@zama-fhe/relayer-sdk/web" } } : {},
  build: {
    target: "es2022",
    // The only chunk over 500 kB is Zama's relayer SDK (and its WASM), which loads lazily when a player
    // picks a Sepolia mode; the page itself starts from a ~21 kB script.
    chunkSizeWarningLimit: 600,
  },
  worker: { format: "es" },
});
