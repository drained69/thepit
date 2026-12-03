// Wallet/config checks that must not pull in ethers: they run on every page load.
import type { ContractTransactionReceipt, ContractTransactionResponse, Eip1193Provider, Signer } from "ethers";

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

export function chainAvailable(address: string | undefined): string | null {
  if (!address) return "No contract address configured (set VITE_PIT_ADDRESS or add ?pit=0x… to the URL).";
  if (!window.ethereum)
    return onPhone()
      ? "Phone browsers have no wallet. Open this page in your wallet app's browser (for example MetaMask → Browser) to play."
      : "No browser wallet found. Install MetaMask (or similar) and switch to Sepolia.";
  return null;
}

/** Get the wallet onto Sepolia: switch, or add Sepolia first if the wallet does not know it yet. */
export async function ensureSepolia(eth: Eip1193Provider, chainId: bigint) {
  const current = BigInt((await eth.request({ method: "eth_chainId" })) as string);
  if (current === chainId) return;
  const hex = `0x${chainId.toString(16)}`;
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
  } catch (e) {
    if ((e as { code?: number }).code !== 4902 || chainId !== 11155111n) throw e;
    await eth.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: hex,
          chainName: "Sepolia",
          nativeCurrency: { name: "Sepolia ETH", symbol: "ETH", decimals: 18 },
          rpcUrls: ["https://ethereum-sepolia-rpc.publicnode.com"],
          blockExplorerUrls: ["https://sepolia.etherscan.io"],
        },
      ],
    });
  }
}

export const NEED_GAS =
  "Your wallet has no Sepolia ETH for gas. Get some free from a Sepolia faucet (the link is above the game), then try again.";

/** Turn wallet and RPC errors into a sentence a player can act on. */
/** An expected situation explained to the player, shown as-is (no "Error:" prefix). */
export const notice = (message: string) => Object.assign(new Error(message), { name: "Notice" });

export function friendlyError(e: unknown): string {
  if (e instanceof Error && e.name === "Notice") return e.message;
  const err = e as {
    code?: number | string;
    shortMessage?: string;
    message?: string;
    info?: { error?: { code?: number } };
  };
  const text = `${err.shortMessage ?? ""} ${err.message ?? ""}`;
  if (
    err.code === "ACTION_REJECTED" ||
    err.code === 4001 ||
    err.info?.error?.code === 4001 ||
    /user (rejected|denied)/i.test(text)
  )
    return "You cancelled that in your wallet. Nothing was sent.";
  if (err.code === "INSUFFICIENT_FUNDS" || /insufficient funds/i.test(text)) return NEED_GAS;
  if (NOT_YET_GRANTED.test(text))
    return "Zama's relayer has not caught up with Sepolia yet. Wait a few seconds, then press the same button again to resume your game.";
  if (/relayer|fetch failed|Failed to fetch|NetworkError/i.test(text))
    return "Could not reach Zama's relayer or the Sepolia network. Check your connection and try again.";
  if (err.code === 4902 || /Unrecognized chain|unknown chain/i.test(text))
    return "Your wallet could not switch to Sepolia. Add the Sepolia network in your wallet and try again.";
  return `Error: ${err.shortMessage ?? err.message ?? String(e)}`;
}

/** Stop before encrypting anything when the wallet cannot pay for the transaction. */
export async function requireGas(signer: Signer) {
  const balance = await signer.provider!.getBalance(await signer.getAddress());
  if (balance === 0n) throw Object.assign(new Error(NEED_GAS), { code: "INSUFFICIENT_FUNDS" });
}

/** A touch device without a desktop pointer: wallets live in their own apps there. */
export function onPhone(): boolean {
  return window.matchMedia?.("(pointer: coarse)").matches && !window.matchMedia("(pointer: fine)").matches;
}

/**
 * Waits for a transaction to be mined, then for the wallet's RPC node to reach that block. Public RPCs are often
 * load-balanced, and a node that is a block behind answers the next read from before the transaction (no game yet,
 * empty handles), which the relayer then refuses to decrypt.
 */
export async function confirmed(
  sent: Promise<ContractTransactionResponse> | ContractTransactionResponse,
): Promise<ContractTransactionReceipt> {
  const tx = await sent;
  const receipt = await tx.wait();
  if (!receipt) throw new Error("The transaction was dropped. Please try again.");
  for (let i = 0; i < 30 && (await tx.provider.getBlockNumber()) < receipt.blockNumber; i++) await pause(1000);
  return receipt;
}

export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The relayer's answer when it has not yet seen the ACL grant for a handle the chain just produced. */
const NOT_YET_GRANTED = /not authorized to (user )?decrypt|not allowed (for|to) (public )?decrypt/i;

/**
 * Decrypts once Zama's relayer has caught up. A turn's transaction grants your new handles in the block it is
 * mined in, but the relayer checks the ACL against its own view of Sepolia, which can be a few blocks behind.
 * Asking straight away is then refused as "not authorized"; asking again a moment later succeeds.
 */
export async function whenGranted<T>(decrypt: () => Promise<T>, progress: (msg: string) => void): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await decrypt();
    } catch (e) {
      const text = String((e as Error)?.message ?? e);
      if (attempt >= 12 || !NOT_YET_GRANTED.test(text)) throw e;
      progress("Waiting for Zama's relayer to catch up with Sepolia…");
      await pause(2500);
    }
  }
}
