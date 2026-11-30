// Creates the FHE client the game talks to.
// - Normal builds: Zama's relayer SDK on Sepolia.
// - VITE_FHEVM=local builds (development and UI tests only): Zama's mock against a local `npx hardhat node`, so the
//   exact same UI can be played end to end on a laptop. The mock is only bundled into local builds.
import { BrowserProvider, Contract, type Eip1193Provider } from "ethers";

export type FhevmInstance = Awaited<ReturnType<(typeof import("@zama-fhe/relayer-sdk/web"))["createInstance"]>>;

export const LOCAL = import.meta.env.VITE_FHEVM === "local";
export const CHAIN_ID = LOCAL ? 31337n : 11155111n;

export async function createFhe(eth: Eip1193Provider): Promise<FhevmInstance> {
  const sdk = await import("@zama-fhe/relayer-sdk/web");
  await sdk.initSDK();
  if (!LOCAL) return sdk.createInstance({ ...sdk.SepoliaConfig, network: eth });

  const { MockFhevmInstance } = await import("@fhevm/mock-utils");
  const provider = new BrowserProvider(eth);
  const meta = await provider.send("fhevm_relayer_metadata", []);
  const domain = async (address: string) =>
    new Contract(
      address,
      [
        "function eip712Domain() view returns (bytes1, string, string, uint256 chainId, address verifyingContract, bytes32, uint256[])",
      ],
      provider,
    ).eip712Domain();
  const [kms, input] = await Promise.all([domain(meta.KMSVerifierAddress), domain(meta.InputVerifierAddress)]);
  const instance = await MockFhevmInstance.create(
    provider,
    provider,
    {
      aclContractAddress: meta.ACLAddress,
      chainId: Number(meta.chainId),
      gatewayChainId: Number(kms.chainId),
      inputVerifierContractAddress: meta.InputVerifierAddress,
      kmsContractAddress: meta.KMSVerifierAddress,
      verifyingContractAddressDecryption: kms.verifyingContract,
      verifyingContractAddressInputVerification: input.verifyingContract,
    },
    { inputVerifierProperties: {}, kmsVerifierProperties: {} } as never,
  );
  return instance as unknown as FhevmInstance;
}

/** The ACL contract address (for spectator delegation). */
export async function aclAddress(eth: Eip1193Provider): Promise<string> {
  if (!LOCAL) return (await import("@zama-fhe/relayer-sdk/web")).SepoliaConfig.aclContractAddress as string;
  return (await new BrowserProvider(eth).send("fhevm_relayer_metadata", [])).ACLAddress;
}
