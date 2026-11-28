import { defineConfig } from "vite";

export default defineConfig({
  // The relayer SDK ships its own WASM; let Vite serve it as-is instead of pre-bundling it.
  optimizeDeps: { exclude: ["@zama-fhe/relayer-sdk"] },
  build: { target: "es2022" },
  worker: { format: "es" },
});
