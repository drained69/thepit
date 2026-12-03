// Sepolia mode: the real game. Every position, strength and warlord decision lives on-chain as an
// FHE ciphertext. This tab only ever decrypts what the contract's ACL grants to your wallet (or, in
// spectator mode, what a player delegated to you through Zama's ACL).
import { confirmed, ensureSepolia, pause, requireGas, whenGranted } from "./env";
import { BrowserProvider, Contract, getAddress, hexlify, type Eip1193Provider, type Signer } from "ethers";
import {
  DEAD,
  UNKNOWN,
  type Backend,
  type Cell,
  type Difficulty,
  type Hall,
  type Order,
  type Outcome,
  type Progress,
  type Restored,
  type Reveal,
  type Snapshot,
  type Wallet,
} from "./types";

import { CHAIN_ID, LOCAL, aclAddress, createFhe, type FhevmInstance } from "./fhe";
type Clear = Readonly<Record<`0x${string}`, bigint | boolean | `0x${string}`>>;

const ZERO = "0x0000000000000000000000000000000000000000000000000000000000000000";
const STALE = "Sepolia is slow to show your latest move. Wait a few seconds, then press Play on Sepolia to resume.";

const PIT_ABI = [
  "event GameStarted(uint256 indexed gameId, address indexed player, uint8 difficulty)",
  "function startGame(uint8 difficulty, bytes32 hqRow, bytes32 hqCol, bytes32 s0, bytes32 s1, bytes proof) returns (uint256)",
  "function hallOfFame() view returns ((address player, uint64 gameId, uint8 turns, uint8 difficulty)[])",
  "function statsOf(address) view returns (uint32 finished, uint32 victories, uint32 defeats, uint32 survived, uint8 bestVictoryTurns)",
  "function commitOrders(uint256 gameId, bytes32 order0, bytes32 order1, bytes proof)",
  "function resolve(uint256 gameId)",
  "function finish(uint256 gameId, bytes cleartexts, bytes proof)",
  "function placeStake(uint256 gameId, bytes32 amount, bytes proof)",
  "function scout(uint256 gameId, bytes32 foe, bytes proof)",
  "function embers() view returns (address)",
  "function gameInfo(uint256 gameId) view returns (address player, uint8 turn, uint8 phase, uint8 outcome)",
  "function latestGameOf(address) view returns (uint256)",
  "function myHandles(uint256 gameId) view returns (bytes32[8])",
  "function viewHandles(uint256 gameId) view returns (bytes32[8])",
  "function statusHandles(uint256 gameId) view returns (bytes32[3])",
  "function revealHandles(uint256 gameId) view returns (bytes32[18])",
  "function embersHandles(uint256 gameId) view returns (bool staked, bytes32 stake, bytes32[4] intel, bytes32[4] intelTurn)",
];

const EMBERS_ABI = [
  "function claim()",
  "function hasClaimed(address) view returns (bool)",
  "function confidentialBalanceOf(address) view returns (bytes32)",
  "function isOperator(address holder, address spender) view returns (bool)",
  "function setOperator(address operator, uint48 until)",
];

const ACL_ABI = [
  "function delegateForUserDecryption(address delegate, address contractAddress, uint64 expirationDate)",
];

type Auth = { publicKey: string; privateKey: string; signature: string; start: number; days: number };

export class SepoliaBackend implements Backend {
  readonly label: string;
  readonly kind = "chain" as const;
  private signer!: Signer;
  /** The wallet account this tab plays as (set by connect). */
  user!: string;
  private pit!: Contract;
  private embers!: Contract;
  private embersAddress!: string;
  private fhe!: FhevmInstance;
  private eth!: Eip1193Provider;
  private gameId = 0n;
  /** The last turn this client has seen. */
  private turn = 0;
  private auth?: Auth;

  /** @param watching a player address to spectate (read-only, via delegated decryption). */
  constructor(
    private readonly address: string,
    readonly watching?: string,
  ) {
    this.label = watching
      ? `Watching ${watching.slice(0, 6)}…${watching.slice(-4)} · ${LOCAL ? "local node" : "Sepolia"}`
      : `Solo · ${LOCAL ? "local node" : "Sepolia"} · encrypted`;
  }

  /** Connect the wallet, switch to Sepolia and load the Zama relayer SDK (WASM). */
  async connect(progress: Progress) {
    progress("Connecting wallet…");
    const eth = window.ethereum!;
    this.eth = eth;
    const provider = new BrowserProvider(eth);
    await provider.send("eth_requestAccounts", []);
    progress("Checking the network…");
    await ensureSepolia(eth, CHAIN_ID);
    progress("Loading Zama FHE (WASM)…");
    await this.attach(eth);
  }

  /**
   * Connects without any prompt, only when this site already has the wallet's permission and Sepolia is
   * selected. Used on page load to show your latest game.
   */
  async connectQuietly(): Promise<boolean> {
    const eth = window.ethereum;
    if (!eth || this.watching) return false;
    const accounts = (await eth.request({ method: "eth_accounts" })) as string[];
    if (!accounts?.length) return false;
    if (BigInt((await eth.request({ method: "eth_chainId" })) as string) !== CHAIN_ID) return false;
    this.eth = eth;
    await this.attach(eth);
    return true;
  }

  private async attach(eth: Eip1193Provider) {
    this.signer = await new BrowserProvider(eth).getSigner();
    this.user = getAddress(await this.signer.getAddress());
    this.pit = new Contract(this.address, PIT_ABI, this.signer);
    this.embersAddress = getAddress(await this.pit.embers());
    this.embers = new Contract(this.embersAddress, EMBERS_ABI, this.signer);
    this.fhe = await createFhe(eth);
  }

  /** Your latest unfinished game (or, when spectating, the watched player's latest game). */
  async resume(progress: Progress): Promise<Snapshot | null> {
    const owner = this.watching ? getAddress(this.watching) : this.user;
    const id: bigint = await this.pit.latestGameOf(owner);
    if (id === 0n) {
      if (this.watching) throw new Error("That player has no game yet.");
      return null;
    }
    const info = await this.pit.gameInfo(id);
    if (!this.watching && Number(info.phase) === 2) return null; // Over
    this.gameId = id;
    if (!this.watching && Number(info.phase) === 1) {
      progress("Finishing last turn (resolve)…");
      await confirmed(this.pit.resolve(id));
    }
    return this.snapshot(progress);
  }

  get current(): number {
    return Number(this.gameId);
  }

  /**
   * Your latest game from public data only. A proven game's fog has lifted (ThePit._liftFog), so its whole
   * map is public: rebuild it without asking the wallet for anything. A game still in play is only reported.
   */
  async restore(): Promise<Restored> {
    const id: bigint = await this.pit.latestGameOf(this.user);
    if (id === 0n) return null;
    const info = await this.pit.gameInfo(id);
    if (Number(info.phase) !== 2) return { kind: "playing", id: Number(id), turn: Number(info.turn) };
    this.gameId = id;
    const [mh, rh, sh] = await Promise.all([
      this.pit.myHandles(id),
      this.pit.revealHandles(id),
      this.pit.statusHandles(id),
    ]);
    const all = [...mh, ...rh, ...sh] as string[];
    const pub = await whenGranted(
      () => this.fhe.publicDecrypt(all),
      () => undefined,
    );
    const v = (h: string) => pub.clearValues[h as `0x${string}`];
    const n = (h: string) => Number(v(h));
    const outcome = (["", "Victory", "Defeat", "Survived"] as const)[Number(info.outcome)] as Outcome;
    const snap: Snapshot = {
      turn: Number(info.turn),
      mine: [0, 1].map((m) => ({ r: n(mh[m * 3]), c: n(mh[m * 3 + 1]), s: n(mh[m * 3 + 2]) })),
      hq: { r: n(mh[6]), c: n(mh[7]) },
      view: [0, 1, 2, 3].map(() => ({ r: DEAD, c: DEAD })),
      lost: Boolean(v(sh[0])),
      down: [Boolean(v(sh[1])), Boolean(v(sh[2]))],
      stake: null,
      intel: [null, null, null, null],
    };
    const reveal: Reveal = {
      outcome,
      foes: [0, 1, 2, 3].map((f) => ({ r: n(rh[f * 3]), c: n(rh[f * 3 + 1]), s: n(rh[f * 3 + 2]) })),
      foeHq: [
        { r: n(rh[12]), c: n(rh[13]) },
        { r: n(rh[14]), c: n(rh[15]) },
      ],
      aggression: [n(rh[16]), n(rh[17])],
      proof: "kms",
    };
    return { kind: "ended", snap, reveal };
  }

  /** Spectator refresh. */
  async refresh(progress: Progress): Promise<Snapshot> {
    return this.snapshot(progress);
  }

  async hall(): Promise<Hall> {
    const [records, st] = await Promise.all([this.pit.hallOfFame(), this.pit.statsOf(this.user)]);
    return {
      records: records.map((r: { player: string; gameId: bigint; turns: bigint; difficulty: bigint }) => ({
        player: r.player,
        gameId: Number(r.gameId),
        turns: Number(r.turns),
        difficulty: Number(r.difficulty) as Difficulty,
      })),
      mine: {
        finished: Number(st.finished),
        victories: Number(st.victories),
        defeats: Number(st.defeats),
        survived: Number(st.survived),
        best: Number(st.bestVictoryTurns) || null,
      },
      me: this.user,
    };
  }

  async start(hq: Cell, s0: number, s1: number, difficulty: Difficulty, progress: Progress): Promise<Snapshot> {
    await requireGas(this.signer);
    progress("Encrypting your throne and strengths…");
    const enc = await this.fhe
      .createEncryptedInput(this.address, this.user)
      .add8(hq.r)
      .add8(hq.c)
      .add8(s0)
      .add8(s1)
      .encrypt();
    progress("Descending into the pit (transaction)…");
    const receipt = await confirmed(
      this.pit.startGame(
        difficulty,
        hexlify(enc.handles[0]),
        hexlify(enc.handles[1]),
        hexlify(enc.handles[2]),
        hexlify(enc.handles[3]),
        hexlify(enc.inputProof),
      ),
    );
    // The new game's id comes from the transaction itself, never from a read that could predate it.
    const started = receipt.logs
      .map((log) => this.pit.interface.parseLog(log))
      .find((event) => event?.name === "GameStarted");
    this.gameId = started ? (started.args.gameId as bigint) : await this.pit.latestGameOf(this.user);
    return this.snapshot(progress);
  }

  async play(o0: Order, o1: Order, progress: Progress): Promise<Snapshot> {
    progress("Encrypting your orders…");
    const enc = await this.fhe.createEncryptedInput(this.address, this.user).add8(o0).add8(o1).encrypt();
    progress("Sealing orders · the warlords move (tx 1 of 2)…");
    const before = this.turn;
    await confirmed(
      this.pit.commitOrders(this.gameId, hexlify(enc.handles[0]), hexlify(enc.handles[1]), hexlify(enc.inputProof)),
    );
    progress("The pit resolves: battles, thrones, vision (tx 2 of 2)…");
    await confirmed(this.pit.resolve(this.gameId));
    return this.snapshot(progress, before + 1);
  }

  async finish(progress: Progress): Promise<Reveal> {
    const before = await this.balanceOrNull(progress);
    // A retry after a slow reveal must not send `finish` again: it would revert on a finished game.
    let proof: string | undefined;
    if (Number((await this.pit.gameInfo(this.gameId)).phase) !== 2) {
      progress("Asking the Zama KMS to sign the outcome…");
      const sh: string[] = await this.pit.statusHandles(this.gameId);
      const res = await whenGranted(() => this.fhe.publicDecrypt([...sh]), progress);
      progress("Proving the outcome on-chain (and paying out any stake)…");
      await confirmed(this.pit.finish(this.gameId, res.abiEncodedClearValues, res.decryptionProof));
      proof = res.decryptionProof;
    }

    progress("The fog lifts: decrypting the House…");
    const rh: string[] = await this.pit.revealHandles(this.gameId);
    const pub = await whenGranted(() => this.fhe.publicDecrypt([...rh]), progress);
    const v = (i: number) => Number(pub.clearValues[rh[i] as `0x${string}`]);
    const info = await this.pit.gameInfo(this.gameId);
    const outcome = (["", "Victory", "Defeat", "Survived"] as const)[Number(info.outcome)] as Outcome;
    const e = await this.pit.embersHandles(this.gameId);
    const after = e.staked ? await this.balanceOrNull(progress) : null;
    return {
      outcome,
      foes: [0, 1, 2, 3].map((f) => ({ r: v(f * 3), c: v(f * 3 + 1), s: v(f * 3 + 2) })),
      foeHq: [
        { r: v(12), c: v(13) },
        { r: v(14), c: v(15) },
      ],
      aggression: [v(16), v(17)],
      proof: proof ?? "kms",
      payout: e.staked && before !== null && after !== null ? after - before : undefined,
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Embers (ERC-7984 confidential token)
  // ---------------------------------------------------------------------------------------------

  async wallet(progress: Progress): Promise<Wallet> {
    const claimed: boolean = await this.embers.hasClaimed(this.user);
    return { balance: (await this.balanceOrNull(progress)) ?? 0, claimed };
  }

  async claim(progress: Progress): Promise<Wallet> {
    await requireGas(this.signer);
    progress("Claiming 100 embers from the faucet…");
    await confirmed(this.embers.claim());
    return this.wallet(progress);
  }

  async stake(amount: number, progress: Progress): Promise<Snapshot> {
    if (!(await this.embers.hasClaimed(this.user))) {
      progress("First stake: claiming your free 100 embers…");
      await confirmed(this.embers.claim());
    }
    await this.ensureOperator(progress);
    progress(`Encrypting a stake of ${amount} embers…`);
    const enc = await this.fhe.createEncryptedInput(this.address, this.user).add64(amount).encrypt();
    progress("Placing your sealed stake…");
    await confirmed(this.pit.placeStake(this.gameId, hexlify(enc.handles[0]), hexlify(enc.inputProof)));
    return this.snapshot(progress);
  }

  async scout(foe: number, progress: Progress): Promise<Snapshot> {
    await this.ensureOperator(progress);
    progress("Paying a scout (the foe you picked and the payment are both encrypted)…");
    const enc = await this.fhe.createEncryptedInput(this.address, this.user).add8(foe).encrypt();
    await confirmed(this.pit.scout(this.gameId, hexlify(enc.handles[0]), hexlify(enc.inputProof)));
    return this.snapshot(progress);
  }

  /** Let `friend` watch your games: Zama ACL user-decryption delegation for this contract, 24 h. */
  async delegate(friend: string, progress: Progress) {
    progress("Delegating your view through Zama's ACL…");
    const acl = new Contract(await aclAddress(this.eth), ACL_ABI, this.signer);
    const expiry = Math.floor(Date.now() / 1000) + 24 * 3600;
    await confirmed(acl.delegateForUserDecryption(getAddress(friend), this.address, expiry));
  }

  // ---------------------------------------------------------------------------------------------

  private async ensureOperator(progress: Progress) {
    if (await this.embers.isOperator(this.user, this.address)) return;
    progress("Allowing ThePit to move your embers (ERC-7984 operator, 30 days)…");
    const until = Math.floor(Date.now() / 1000) + 30 * 24 * 3600;
    await confirmed(this.embers.setOperator(this.address, until));
  }

  private async balanceOrNull(progress: Progress): Promise<number | null> {
    if (this.watching) return null;
    const h: string = await this.embers.confidentialBalanceOf(this.user);
    if (h === ZERO) return 0;
    const clear = await this.userDecrypt([{ handle: h, contractAddress: this.embersAddress }], progress);
    return Number(clear[h as `0x${string}`]);
  }

  /** Reads the game, waiting out an RPC node that is still behind (empty handles, or the turn not yet advanced). */
  private async readGame(minTurn: number) {
    for (let attempt = 0; ; attempt++) {
      const [info, mh, vh, sh, eh] = await Promise.all([
        this.pit.gameInfo(this.gameId),
        this.pit.myHandles(this.gameId),
        this.pit.viewHandles(this.gameId),
        this.pit.statusHandles(this.gameId),
        this.pit.embersHandles(this.gameId),
      ]);
      const ready = Number(info.turn) >= minTurn && ![...mh, ...vh, ...sh].includes(ZERO);
      if (ready) return { info, mh, vh, sh, eh };
      if (attempt >= 15) throw new Error(STALE);
      await pause(1500);
    }
  }

  private async snapshot(progress: Progress, minTurn = 0): Promise<Snapshot> {
    const { info, mh, vh, sh, eh } = await this.readGame(minTurn);
    this.turn = Number(info.turn);
    // Only handles that exist are sent to the relayer; an unset one reads as its default below.
    const handles = [...mh, ...vh, ...eh.intel, ...eh.intelTurn, ...(eh.staked ? [eh.stake] : [])].filter(
      (h) => h !== ZERO,
    ) as string[];
    progress(this.watching ? "Decrypting the view they shared with you…" : "Decrypting what only you can see…");
    const mine = await this.userDecrypt(
      handles.map((handle) => ({ handle, contractAddress: this.address })),
      progress,
    );
    const n = (h: string, unset = 0) => (h === ZERO ? unset : Number(mine[h as `0x${string}`]));
    progress("Reading the public status flags…");
    const status = await whenGranted(() => this.fhe.publicDecrypt([...sh]), progress);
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
      stake: eh.staked ? n(eh.stake) : null,
      intel: [0, 1, 2, 3].map((f) => {
        const s = n(eh.intel[f], UNKNOWN);
        return s === UNKNOWN ? null : { s, turn: n(eh.intelTurn[f]) };
      }),
    };
  }

  /**
   * One wallet signature per session authorises the relayer to re-encrypt values for this tab.
   * As a spectator the signature is a *delegated* request on behalf of the watched player.
   */
  private async userDecrypt(pairs: { handle: string; contractAddress: string }[], progress: Progress): Promise<Clear> {
    // A spectator is only delegated for ThePit, so their request must name that contract alone.
    const contracts = this.watching ? [this.address] : [this.address, this.embersAddress];
    if (!this.auth) {
      progress("Sign once to decrypt your view for this session…");
      const { publicKey, privateKey } = this.fhe.generateKeypair();
      const start = Math.floor(Date.now() / 1000);
      const days = 1;
      let signature: string;
      if (this.watching) {
        const eip = this.fhe.createDelegatedUserDecryptEIP712(
          publicKey,
          contracts,
          getAddress(this.watching),
          start,
          days,
        );
        signature = await this.signer.signTypedData(
          eip.domain,
          { DelegatedUserDecryptRequestVerification: [...eip.types.DelegatedUserDecryptRequestVerification] },
          eip.message,
        );
      } else {
        const eip = this.fhe.createEIP712(publicKey, contracts, start, days);
        signature = await this.signer.signTypedData(
          eip.domain,
          { UserDecryptRequestVerification: [...eip.types.UserDecryptRequestVerification] },
          eip.message,
        );
      }
      this.auth = { publicKey, privateKey, signature: signature.replace(/^0x/, ""), start, days };
    }
    const a = this.auth;
    const unique = [...new Map(pairs.map((p) => [p.handle, p])).values()];
    if (this.watching) {
      const owner = getAddress(this.watching);
      return whenGranted(
        () =>
          this.fhe.delegatedUserDecrypt(
            unique,
            a.privateKey,
            a.publicKey,
            a.signature,
            contracts,
            owner,
            this.user,
            a.start,
            a.days,
          ),
        progress,
      );
    }
    return whenGranted(
      () => this.fhe.userDecrypt(unique, a.privateKey, a.publicKey, a.signature, contracts, this.user, a.start, a.days),
      progress,
    );
  }
}
