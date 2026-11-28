// Sepolia mode: the real game. Every position, strength and warlord decision lives on-chain as an
// FHE ciphertext. This tab only ever decrypts what the contract's ACL grants to your wallet.
import { BrowserProvider, Contract, getAddress, hexlify, type Eip1193Provider, type Signer } from "ethers";
import {
  DEAD,
  type Backend,
  type Cell,
  type Order,
  type Outcome,
  type Progress,
  type Reveal,
  type Snapshot,
} from "./types";

type FhevmInstance = Awaited<ReturnType<typeof import("@zama-fhe/relayer-sdk/web").createInstance>>;

const SEPOLIA_CHAIN_ID = 11155111n;

const ABI = [
  "function startGame(bytes32 hqRow, bytes32 hqCol, bytes32 s0, bytes32 s1, bytes proof) returns (uint256)",
  "function commitOrders(uint256 gameId, bytes32 order0, bytes32 order1, bytes proof)",
  "function resolve(uint256 gameId)",
  "function finish(uint256 gameId, bytes cleartexts, bytes proof)",
  "function gameInfo(uint256 gameId) view returns (address player, uint8 turn, uint8 phase, uint8 outcome)",
  "function latestGameOf(address) view returns (uint256)",
  "function myHandles(uint256 gameId) view returns (bytes32[8])",
  "function viewHandles(uint256 gameId) view returns (bytes32[8])",
  "function statusHandles(uint256 gameId) view returns (bytes32[3])",
  "function revealHandles(uint256 gameId) view returns (bytes32[18])",
  "event GameStarted(uint256 indexed gameId, address indexed player)",
];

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

export class SepoliaBackend implements Backend {
  readonly label = "Sepolia (encrypted with Zama FHEVM)";
  private signer!: Signer;
  private user!: string;
  private pit!: Contract;
  private fhe!: FhevmInstance;
  private gameId = 0n;
  private decryptAuth?: { publicKey: string; privateKey: string; signature: string; start: number; days: number };

  constructor(private readonly address: string) {}

  /** Connect the wallet, switch to Sepolia and load the Zama relayer SDK (WASM). */
  async connect(progress: Progress) {
    progress("Connecting wallet…");
    const eth = window.ethereum!;
    const provider = new BrowserProvider(eth);
    await provider.send("eth_requestAccounts", []);
    if ((await provider.getNetwork()).chainId !== SEPOLIA_CHAIN_ID) {
      progress("Switching to Sepolia…");
      await provider.send("wallet_switchEthereumChain", [{ chainId: "0xaa36a7" }]);
    }
    this.signer = await new BrowserProvider(eth).getSigner();
    this.user = getAddress(await this.signer.getAddress());
    this.pit = new Contract(this.address, ABI, this.signer);

    progress("Loading Zama FHE (WASM)…");
    const sdk = await import("@zama-fhe/relayer-sdk/web");
    await sdk.initSDK();
    this.fhe = await sdk.createInstance({ ...sdk.SepoliaConfig, network: eth });
  }

  /** Returns the snapshot of your latest unfinished game, if any. */
  async resume(progress: Progress): Promise<Snapshot | null> {
    const id: bigint = await this.pit.latestGameOf(this.user);
    if (id === 0n) return null;
    const info = await this.pit.gameInfo(id);
    if (Number(info.phase) === 2) return null; // Over
    this.gameId = id;
    if (Number(info.phase) === 1) {
      progress("Finishing last turn (resolve)…");
      await (await this.pit.resolve(id)).wait();
    }
    return this.snapshot(progress);
  }

  async start(hq: Cell, s0: number, s1: number, progress: Progress): Promise<Snapshot> {
    progress("Encrypting your throne and strengths…");
    const enc = await this.fhe
      .createEncryptedInput(this.address, this.user)
      .add8(hq.r)
      .add8(hq.c)
      .add8(s0)
      .add8(s1)
      .encrypt();
    progress("Descending into the pit (transaction)…");
    const tx = await this.pit.startGame(
      hexlify(enc.handles[0]),
      hexlify(enc.handles[1]),
      hexlify(enc.handles[2]),
      hexlify(enc.handles[3]),
      hexlify(enc.inputProof),
    );
    await tx.wait();
    this.gameId = await this.pit.latestGameOf(this.user);
    return this.snapshot(progress);
  }

  async play(o0: Order, o1: Order, progress: Progress): Promise<Snapshot> {
    progress("Encrypting your orders…");
    const enc = await this.fhe.createEncryptedInput(this.address, this.user).add8(o0).add8(o1).encrypt();
    progress("Sealing orders · the warlords move (tx 1 of 2)…");
    await (
      await this.pit.commitOrders(
        this.gameId,
        hexlify(enc.handles[0]),
        hexlify(enc.handles[1]),
        hexlify(enc.inputProof),
      )
    ).wait();
    progress("The pit resolves: battles, thrones, vision (tx 2 of 2)…");
    await (await this.pit.resolve(this.gameId)).wait();
    return this.snapshot(progress);
  }

  async finish(progress: Progress): Promise<Reveal> {
    progress("Asking the Zama KMS to sign the outcome…");
    const sh: string[] = await this.pit.statusHandles(this.gameId);
    const res = await this.fhe.publicDecrypt([...sh]);
    progress("Proving the outcome on-chain…");
    await (await this.pit.finish(this.gameId, res.abiEncodedClearValues, res.decryptionProof)).wait();

    progress("The fog lifts: decrypting the House…");
    const rh: string[] = await this.pit.revealHandles(this.gameId);
    const pub = await this.fhe.publicDecrypt([...rh]);
    const v = (i: number) => Number(pub.clearValues[rh[i] as `0x${string}`]);
    const info = await this.pit.gameInfo(this.gameId);
    const outcome = (["", "Victory", "Defeat", "Survived"] as const)[Number(info.outcome)] as Outcome;
    return {
      outcome,
      foes: [0, 1, 2, 3].map((f) => ({ r: v(f * 3), c: v(f * 3 + 1), s: v(f * 3 + 2) })),
      foeHq: [
        { r: v(12), c: v(13) },
        { r: v(14), c: v(15) },
      ],
      aggression: [v(16), v(17)],
      proof: res.decryptionProof,
    };
  }

  // -----------------------------------------------------------------------------------------------

  private async snapshot(progress: Progress): Promise<Snapshot> {
    const [info, mh, vh, sh] = await Promise.all([
      this.pit.gameInfo(this.gameId),
      this.pit.myHandles(this.gameId),
      this.pit.viewHandles(this.gameId),
      this.pit.statusHandles(this.gameId),
    ]);
    progress("Decrypting what only you can see…");
    const mine = await this.userDecrypt([...mh, ...vh]);
    const n = (h: string) => Number(mine[h as `0x${string}`]);
    progress("Reading the public status flags…");
    const status = await this.fhe.publicDecrypt([...sh]);
    const b = (h: string) => Boolean(status.clearValues[h as `0x${string}`]);
    return {
      turn: Number(info.turn),
      mine: [0, 1].map((m) => ({ r: n(mh[m * 3]), c: n(mh[m * 3 + 1]), s: n(mh[m * 3 + 2]) })),
      hq: { r: n(mh[6]), c: n(mh[7]) },
      view: [0, 1, 2, 3].map((f) => {
        const r = n(vh[f * 2]);
        const c = n(vh[f * 2 + 1]);
        return r === DEAD ? { r: DEAD, c: DEAD } : { r, c };
      }),
      lost: b(sh[0]),
      down: [b(sh[1]), b(sh[2])],
    };
  }

  /** User decryption: one wallet signature per session authorises the relayer to re-encrypt for you. */
  private async userDecrypt(handles: string[]) {
    if (!this.decryptAuth) {
      const { publicKey, privateKey } = this.fhe.generateKeypair();
      const start = Math.floor(Date.now() / 1000);
      const days = 1;
      const eip712 = this.fhe.createEIP712(publicKey, [this.address], start, days);
      const signature = await this.signer.signTypedData(
        eip712.domain,
        { UserDecryptRequestVerification: [...eip712.types.UserDecryptRequestVerification] },
        eip712.message,
      );
      this.decryptAuth = { publicKey, privateKey, signature: signature.replace(/^0x/, ""), start, days };
    }
    const a = this.decryptAuth;
    const unique = [...new Set(handles)];
    return this.fhe.userDecrypt(
      unique.map((handle) => ({ handle, contractAddress: this.address })),
      a.privateKey,
      a.publicKey,
      a.signature,
      [this.address],
      this.user,
      a.start,
      a.days,
    );
  }
}
