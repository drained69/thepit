import { defineConfig } from "vite";

export default defineConfig({
  // GitHub Pages serves a project site under /<repo>/; set VITE_BASE=/<repo>/ when building for it.
  base: process.env.VITE_BASE ?? "/",
  // The relayer SDK ships its own WASM; let Vite serve it as-is instead of pre-bundling it.
  optimizeDeps: { exclude: ["@zama-fhe/relayer-sdk"] },
  build: { target: "es2022" },
  worker: { format: "es" },
});
