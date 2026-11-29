// Wallet/config checks that must not pull in ethers: they run on every page load.
import type { Eip1193Provider } from "ethers";

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

export function chainAvailable(address: string | undefined): string | null {
  if (!address) return "No contract address configured (set VITE_PIT_ADDRESS or add ?pit=0x… to the URL).";
  if (!window.ethereum) return "No browser wallet found. Install MetaMask (or similar) and switch to Sepolia.";
  return null;
}
