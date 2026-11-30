// Shared helpers for the end-to-end scripts: load the shipped frontend clients in Node and wire them to a
// Hardhat signer, with Hardhat's `fhevm` object standing in for Zama's browser relayer SDK (same API).
import { Contract, getAddress } from "ethers";
import { deployments, ethers, fhevm, network } from "hardhat";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { Cell, Snapshot } from "../../frontend/src/types";

(globalThis as { location?: unknown }).location = { href: "http://localhost:5173/" };

const nodeRequire = createRequire(__filename);

// Just the parts of the frontend clients this script drives (kept local so the Node type-check does not
// pull in the browser-only Zama SDK typings).
export type Progress = (m: string) => void;
export type Reveal = { outcome: string; payout?: number; foeHq: Cell[] };
export interface Client {
  start(hq: Cell, s0: number, s1: number, difficulty: 0 | 1 | 2, p: Progress): Promise<Snapshot>;
  stake(amount: number, p: Progress): Promise<Snapshot>;
  play(o0: 0 | 1 | 2 | 3 | 4, o1: 0 | 1 | 2 | 3 | 4, p: Progress): Promise<Snapshot>;
  finish(p: Progress): Promise<Reveal>;
  wallet(p: Progress): Promise<{ balance: number; claimed: boolean }>;
  hall(p?: Progress): Promise<{ mine: { victories: number; defeats: number } }>;
}
export interface DuelClient extends Client {
  openDuels(scan?: number): Promise<{ id: number; creator: string }[]>;
  duel: { id: number; side: number } | null;
  ended: boolean;
  inviteLink(): string;
}
export interface SoloClient extends Client {
  resume(p: Progress): Promise<Snapshot | null>;
  delegate(friend: string, p: Progress): Promise<void>;
}
export type Frontend = {
  DuelBackend: new (address: string, invite?: number) => DuelClient;
  SepoliaBackend: new (address: string, watching?: string) => SoloClient;
};

export const abi = (n: string) => JSON.parse(readFileSync(`artifacts/contracts/${n}.sol/${n}.json`, "utf8")).abi;
let step = 0;
export const ok = (m: string) => console.log(`  ${String(++step).padStart(2)}. ${m}`);
export const quiet = () => {};
export function assert(c: unknown, m: string): asserts c {
  if (!c) throw new Error(`FAILED: ${m}`);
}

export async function wire(
  b: object,
  signer: Awaited<ReturnType<typeof ethers.getSigners>>[number],
  main: string,
  mainAbi: string,
  field: string,
) {
  const emb = (await deployments.get("Embers")).address;
  Object.assign(b, {
    signer,
    user: getAddress(signer.address),
    [field]: new Contract(main, abi(mainAbi), signer),
    embers: new Contract(emb, abi("Embers"), signer),
    embersAddress: getAddress(emb),
    fhe: fhevm,
    eth: network.provider, // the "injected wallet": Hardhat's EIP-1193 provider
  });
}

/** Bundle the shipped frontend clients (ES modules) to CommonJS so this Hardhat script can load them. */
export function loadFrontend(): Frontend {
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
    external: ["ethers", "@zama-fhe/relayer-sdk/web", "@fhevm/mock-utils"],
    // Same as a `VITE_FHEVM=local` browser build: the clients talk to the local node.
    define: { "import.meta.env": JSON.stringify({ VITE_FHEVM: "local" }) },
    outfile: out,
    logLevel: "error",
  });
  return nodeRequire(resolve(out)) as Frontend;
}
