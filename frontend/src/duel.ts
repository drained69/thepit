// Duel mode on Sepolia: two players, one pit, sealed simultaneous orders. Each wallet decrypts only its
// own side and what its own armies can see; nothing else about the rival is ever readable until the end.
import { confirmed, ensureSepolia, notice, pause, requireGas, whenGranted } from "./env";
import { BrowserProvider, Contract, getAddress, hexlify, type Eip1193Provider, type Signer } from "ethers";
import {
  DEAD,
  type Backend,
  type Cell,
  type Difficulty,
  type Hall,
  type Order,
  type Progress,
  type Restored,
  type Reveal,
  type Snapshot,
  type Wallet,
} from "./types";

import { CHAIN_ID, LOCAL, createFhe, type FhevmInstance } from "./fhe";
type Clear = Readonly<Record<`0x${string}`, bigint | boolean | `0x${string}`>>;

const ZERO = "0x0000000000000000000000000000000000000000000000000000000000000000";
const POLL_MS = 5000;

const DUEL_ABI = [
  "event DuelCreated(uint256 indexed duelId, address indexed creator)",
  "function createDuel(bytes32 hqRow, bytes32 hqCol, bytes32 s0, bytes32 s1, bytes proof) returns (uint256)",
  "function joinDuel(uint256 duelId, bytes32 hqRow, bytes32 hqCol, bytes32 s0, bytes32 s1, bytes proof)",
  "function cancelDuel(uint256 duelId)",
  "function placeStake(uint256 duelId, bytes32 amount, bytes proof)",
  "function commitOrders(uint256 duelId, bytes32 order0, bytes32 order1, bytes proof)",
  "function claimTimeout(uint256 duelId, bytes cleartexts, bytes proof)",
  "function finish(uint256 duelId, bytes cleartexts, bytes proof)",
  "function embers() view returns (address)",
  "function latestDuelOf(address) view returns (uint256)",
  "function duelCount() view returns (uint256)",
  "function recordOf(address) view returns (uint32 wins, uint32 losses, uint32 draws)",
  "function duelInfo(uint256 duelId) view returns (address[2] players, uint8 turn, uint8 status, uint8 outcome, uint8 reason, uint64 deadline, bool[2] committed, bool[2] staked)",
  "function sideHandles(uint256 duelId, uint8 side) view returns (bytes32[8])",
  "function viewHandles(uint256 duelId, uint8 side) view returns (bytes32[4])",
  "function statusHandles(uint256 duelId) view returns (bytes32[2])",
  "function stakeHandle(uint256 duelId, uint8 side) view returns (bytes32)",
];

const EMBERS_ABI = [
  "function claim()",
  "function hasClaimed(address) view returns (bool)",
  "function confidentialBalanceOf(address) view returns (bytes32)",
  "function isOperator(address holder, address spender) view returns (bool)",
  "function setOperator(address operator, uint48 until)",
];

const STATUS = { Open: 0, Active: 1, Over: 2, Cancelled: 3 } as const;

export type DuelState = {
  id: number;
  side: 0 | 1;
  rival: string | null;
  status: number;
  committed: [boolean, boolean];
  deadline: number;
  /** The rival missed the deadline after you sealed: you can claim a forfeit win. */
  canClaim: boolean;
};

export class DuelBackend implements Backend {
  readonly label = `Duel · ${LOCAL ? "local node" : "Sepolia"} · encrypted`;
  readonly kind = "duel" as const;
  /** Latest block time seen (seconds); turn deadlines are compared against this. */
  private now = 0;
  /** When `now` was read, by this computer's clock, to count down between reads. */
  private nowAt = 0;
  /** True once the duel has ended on-chain (proven finish, forfeit or draw). */
  get ended(): boolean {
    return (this.duel?.status ?? 0) >= STATUS.Over;
  }
  duel: DuelState | null = null;
  private signer!: Signer;
  /** The wallet account this tab plays as (set by connect). */
  user!: string;
  private arena!: Contract;
  private embers!: Contract;
  private embersAddress!: string;
  private fhe!: FhevmInstance;
  private auth?: { publicKey: string; privateKey: string; signature: string; start: number; days: number };

  /** @param invite a duel id to join (from an invite link); omit to create a new duel. */
  constructor(
    private readonly address: string,
    readonly invite?: number,
  ) {}

  /** Re-reads who has sealed this turn and the deadline. Public data only: nothing is decrypted. */
  async status(): Promise<DuelState | null> {
    if (!this.duel || this.ended) return this.duel;
    await this.info();
    return this.duel;
  }

  /** Seconds left to seal this turn, by the chain's clock. */
  secondsLeft(): number {
    if (!this.duel?.deadline) return 0;
    return Math.max(0, Math.round(this.duel.deadline - this.now - (Date.now() - this.nowAt) / 1000));
  }

  inviteLink(): string {
    const u = new URL(location.href);
    u.searchParams.set("duel", String(this.duel?.id ?? ""));
    u.searchParams.set("arena", this.address);
    return u.toString();
  }

  async connect(progress: Progress) {
    progress("Connecting wallet…");
    const eth = window.ethereum!;
    const provider = new BrowserProvider(eth);
    await provider.send("eth_requestAccounts", []);
    progress("Checking the network…");
    await ensureSepolia(eth, CHAIN_ID);
    progress("Loading Zama FHE (WASM)…");
    await this.attach(eth);
  }

  /** Connects without any prompt, only when this site already has the wallet's permission and Sepolia is selected. */
  async connectQuietly(): Promise<boolean> {
    const eth = window.ethereum;
    if (!eth) return false;
    const accounts = (await eth.request({ method: "eth_accounts" })) as string[];
    if (!accounts?.length) return false;
    if (BigInt((await eth.request({ method: "eth_chainId" })) as string) !== CHAIN_ID) return false;
    await this.attach(eth);
    return true;
  }

  private async attach(eth: Eip1193Provider) {
    this.signer = await new BrowserProvider(eth).getSigner();
    this.user = getAddress(await this.signer.getAddress());
    this.arena = new Contract(this.address, DUEL_ABI, this.signer);
    this.embersAddress = getAddress(await this.arena.embers());
    this.embers = new Contract(this.embersAddress, EMBERS_ABI, this.signer);
    this.fhe = await createFhe(eth);
  }

  get current(): number {
    return this.duel?.id ?? 0;
  }

  /**
   * A duel you played (the invite's, or your latest), from public data only. When a duel ends both sides'
   * armies and thrones become public (ThePitDuel._end), so its whole map is rebuilt without a wallet prompt.
   */
  async restore(): Promise<Restored> {
    const id = this.invite ?? Number(await this.arena.latestDuelOf(this.user));
    if (!id) return null;
    const i = await this.arena.duelInfo(id);
    if (!(i.players as string[]).some((p) => p.toLowerCase() === this.user.toLowerCase())) return null;
    await this.load(id);
    const d = this.duel!;
    if (d.status <= STATUS.Active) return { kind: "playing", id, turn: Number(i.turn) };
    if (d.status !== STATUS.Over) return null; // cancelled before anyone joined
    const [mh, rh, sh] = await Promise.all([
      this.arena.sideHandles(id, d.side),
      this.arena.sideHandles(id, 1 - d.side),
      this.arena.statusHandles(id),
    ]);
    const all = [...mh, ...rh, ...(sh as string[]).filter((h) => h !== ZERO)] as string[];
    const pub = await whenGranted(
      () => this.fhe.publicDecrypt(all),
      () => undefined,
    );
    const v = (h: string) => (h === ZERO ? false : pub.clearValues[h as `0x${string}`]);
    const n = (h: string) => Number(v(h));
    const rivalLost = Boolean(v(sh[1 - d.side]));
    const snap: Snapshot = {
      turn: Number(i.turn),
      mine: [0, 1].map((m) => ({ r: n(mh[m * 3]), c: n(mh[m * 3 + 1]), s: n(mh[m * 3 + 2]) })),
      hq: { r: n(mh[6]), c: n(mh[7]) },
      view: [0, 1].map(() => ({ r: DEAD, c: DEAD })),
      lost: Boolean(v(sh[d.side])),
      down: [rivalLost, rivalLost],
      stake: null,
      intel: [null, null],
    };
    return { kind: "ended", snap, reveal: this.revealOf(Number(i.outcome), Number(i.reason), rh, n) };
  }

  private revealOf(outcome: number, reason: number, rh: string[], n: (h: string) => number): Reveal {
    const mine = this.duel!.side === 0 ? 1 : 2;
    return {
      outcome: outcome === 3 ? "Draw" : outcome === mine ? "Victory" : "Defeat",
      foes: [0, 1].map((m) => ({ r: n(rh[m * 3]), c: n(rh[m * 3 + 1]), s: n(rh[m * 3 + 2]) })),
      foeHq: [{ r: n(rh[6]), c: n(rh[7]) }],
      aggression: [],
      proof: "kms",
      reason: reason === 3 ? "forfeit" : reason === 2 ? "turns" : "throne",
    };
  }

  /** Your latest duel that is still open or active, if any (and not a different invite). */
  async resume(progress: Progress): Promise<Snapshot | null> {
    if (this.invite) {
      // An invite link stays in the address bar after its duel has started or ended: check before joining.
      const info = await this.arena.duelInfo(this.invite);
      const players = (info.players as string[]).map((p) => p.toLowerCase());
      const status = Number(info.status);
      if (players.includes(this.user.toLowerCase())) {
        // Your own duel: resume it, or show how it ended (the game flow then reveals the proven result).
        await this.load(this.invite);
        return this.snapshot(progress);
      }
      if (status !== STATUS.Open)
        throw notice(
          `Duel #${this.invite} is no longer open: it ${status === STATUS.Active ? "already has two players" : "has ended"}. Press "Leave this invite" to open your own duel, or pick one from the lobby.`,
        );
      return null; // open, and not yours: join it
    }
    const id = Number(await this.arena.latestDuelOf(this.user));
    if (!id) return null;
    await this.load(id);
    if (!this.duel || this.duel.status > STATUS.Active) return null;
    return this.snapshot(progress);
  }

  async start(hq: Cell, s0: number, s1: number, _d: Difficulty, progress: Progress): Promise<Snapshot> {
    await requireGas(this.signer);
    progress("Encrypting your throne and strengths…");
    const enc = await this.fhe
      .createEncryptedInput(this.address, this.user)
      .add8(hq.r)
      .add8(hq.c)
      .add8(s0)
      .add8(s1)
      .encrypt();
    const args = [
      hexlify(enc.handles[0]),
      hexlify(enc.handles[1]),
      hexlify(enc.handles[2]),
      hexlify(enc.handles[3]),
      hexlify(enc.inputProof),
    ];
    if (this.invite) {
      progress(`Joining duel #${this.invite}…`);
      await confirmed(this.arena.joinDuel(this.invite, ...args));
      await this.load(this.invite);
    } else {
      progress("Opening a duel…");
      const receipt = await confirmed(this.arena.createDuel(...args));
      // The new duel's id comes from the transaction itself, never from a read that could predate it.
      const created = receipt.logs
        .map((log) => this.arena.interface.parseLog(log))
        .find((event) => event?.name === "DuelCreated");
      await this.load(Number(created ? created.args.duelId : await this.arena.latestDuelOf(this.user)));
    }
    return this.snapshot(progress);
  }

  async play(o0: Order, o1: Order, progress: Progress): Promise<Snapshot> {
    const d = this.duel!;
    await this.waitFor(
      () => this.duel!.status !== STATUS.Open,
      () => `Waiting for a rival to join duel #${d.id}. Invite link: ${this.inviteLink()}`,
      progress,
    );
    const { turn, status } = await this.info();
    // The duel may already be over (e.g. your rival claimed a timeout): show it instead of sealing.
    if (status !== STATUS.Active) return this.snapshot(progress);
    // Already sealed this turn (e.g. before reloading the page): sealing again would revert, so just wait.
    if (!this.duel!.committed[d.side]) {
      progress("Encrypting your orders…");
      const enc = await this.fhe.createEncryptedInput(this.address, this.user).add8(o0).add8(o1).encrypt();
      progress("Sealing your orders…");
      await confirmed(
        this.arena.commitOrders(d.id, hexlify(enc.handles[0]), hexlify(enc.handles[1]), hexlify(enc.inputProof)),
      );
    }
    // If you sealed second, that transaction already resolved the turn.
    await this.waitFor(
      async () => {
        const i = await this.info();
        return i.turn > turn || i.status !== STATUS.Active || this.now > i.deadline;
      },
      () => {
        const left = Math.max(0, Math.round(this.duel!.deadline - this.now));
        return `Orders sealed. Waiting for your rival's orders (${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left)…`;
      },
      progress,
    );
    return this.snapshot(progress);
  }

  /** After the deadline, end a duel your rival abandoned (or a draw if neither of you sealed). */
  async claimTimeout(progress: Progress): Promise<void> {
    progress("Asking the Zama KMS to sign the duel status…");
    const sh: string[] = await this.arena.statusHandles(this.duel!.id);
    const res = await this.fhe.publicDecrypt([...sh]);
    progress("Claiming the timeout on-chain…");
    await confirmed(this.arena.claimTimeout(this.duel!.id, res.abiEncodedClearValues, res.decryptionProof));
    await this.load(this.duel!.id);
  }

  async finish(progress: Progress): Promise<Reveal> {
    const d = this.duel!;
    const before = await this.balance(progress);
    await this.load(d.id);
    if (this.duel!.status === STATUS.Active) {
      progress("Asking the Zama KMS to sign the outcome…");
      const sh: string[] = await this.arena.statusHandles(d.id);
      const res = await whenGranted(() => this.fhe.publicDecrypt([...sh]), progress);
      progress("Proving the outcome on-chain (and settling the stakes)…");
      await confirmed(this.arena.finish(d.id, res.abiEncodedClearValues, res.decryptionProof));
    }
    progress("The fog lifts: decrypting your rival's side…");
    const info = await this.arena.duelInfo(d.id);
    const rh: string[] = await this.arena.sideHandles(d.id, 1 - d.side);
    const pub = await whenGranted(() => this.fhe.publicDecrypt([...rh]), progress);
    const n = (h: string) => Number(pub.clearValues[h as `0x${string}`]);
    const after = await this.balance(progress);
    const staked = (info.staked as boolean[]).some(Boolean);
    return {
      ...this.revealOf(Number(info.outcome), Number(info.reason), rh, n),
      payout: staked ? after - before : undefined,
    };
  }

  /** Recent duels still waiting for a rival (newest first), excluding your own. */
  async openDuels(scan = 30): Promise<{ id: number; creator: string }[]> {
    const count = Number(await this.arena.duelCount());
    const ids = Array.from({ length: Math.min(scan, count) }, (_, k) => count - k);
    const infos = await Promise.all(ids.map((id) => this.arena.duelInfo(id)));
    return ids
      .map((id, k) => ({ id, creator: getAddress(infos[k].players[0]), status: Number(infos[k].status) }))
      .filter((d) => d.status === STATUS.Open && d.creator !== this.user)
      .map(({ id, creator }) => ({ id, creator }));
  }

  async hall(): Promise<Hall> {
    const r = await this.arena.recordOf(this.user);
    const [w, l, d] = [Number(r.wins), Number(r.losses), Number(r.draws)];
    return {
      records: [],
      mine: { finished: w + l + d, victories: w, defeats: l, survived: d, best: null },
      me: this.user,
    };
  }

  async wallet(progress: Progress): Promise<Wallet> {
    return { balance: await this.balance(progress), claimed: await this.embers.hasClaimed(this.user) };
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
    if (!(await this.embers.isOperator(this.user, this.address))) {
      progress("Allowing the duel arena to move your embers (ERC-7984 operator, 30 days)…");
      await confirmed(this.embers.setOperator(this.address, Math.floor(Date.now() / 1000) + 30 * 86400));
    }
    progress(`Sealing a wager of ${amount} embers. Your rival will never see the amount…`);
    const enc = await this.fhe.createEncryptedInput(this.address, this.user).add64(amount).encrypt();
    await confirmed(this.arena.placeStake(this.duel!.id, hexlify(enc.handles[0]), hexlify(enc.inputProof)));
    return this.snapshot(progress);
  }

  async scout(): Promise<Snapshot> {
    throw new Error("Scouting is a solo-mode feature.");
  }

  // ---------------------------------------------------------------------------------------------

  private async info() {
    const i = await this.arena.duelInfo(this.duel!.id);
    const d = this.duel!;
    d.status = Number(i.status);
    d.committed = [i.committed[0], i.committed[1]];
    d.deadline = Number(i.deadline);
    d.rival = i.players[1 - d.side] === "0x0000000000000000000000000000000000000000" ? null : i.players[1 - d.side];
    // Deadlines are enforced with block time, so judge them by the chain's clock, not this computer's.
    const block = await this.signer.provider!.getBlock("latest");
    this.now = block ? Number(block.timestamp) : Date.now() / 1000;
    this.nowAt = Date.now();
    const late = d.status === STATUS.Active && this.now > d.deadline;
    d.canClaim = late && d.committed[d.side] && !d.committed[1 - d.side];
    return { turn: Number(i.turn), status: d.status, deadline: d.deadline };
  }

  private async load(id: number) {
    const i = await this.arena.duelInfo(id);
    const side = getAddress(i.players[0]) === this.user ? 0 : 1;
    this.duel = { id, side, rival: null, status: 0, committed: [false, false], deadline: 0, canClaim: false };
    await this.info();
  }

  private async waitFor(done: () => boolean | Promise<boolean>, msg: () => string, progress: Progress) {
    for (;;) {
      await this.info();
      if (await done()) return;
      progress(msg());
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }

  private async balance(progress: Progress): Promise<number> {
    const h: string = await this.embers.confidentialBalanceOf(this.user);
    if (h === ZERO) return 0;
    const clear = await this.userDecrypt([{ handle: h, contractAddress: this.embersAddress }], progress);
    return Number(clear[h as `0x${string}`]);
  }

  private async snapshot(progress: Progress): Promise<Snapshot> {
    const d = this.duel!;
    const { turn } = await this.info();
    const read = () =>
      Promise.all([
        this.arena.sideHandles(d.id, d.side),
        this.arena.viewHandles(d.id, d.side),
        this.arena.statusHandles(d.id),
        this.arena.stakeHandle(d.id, d.side),
      ]);
    let [mh, vh, sh, stakeH] = await read();
    // An RPC node that is still behind returns empty handles for a side that was just created: wait it out.
    for (let attempt = 0; [...mh, ...vh].includes(ZERO); attempt++) {
      if (attempt >= 15)
        throw new Error(
          "Sepolia is slow to show your duel. Wait a few seconds, then press the duel button again to resume.",
        );
      await pause(1500);
      [mh, vh, sh, stakeH] = await read();
    }
    const staked = stakeH !== ZERO;
    const handles = [...mh, ...vh, ...(staked ? [stakeH] : [])] as string[];
    progress("Decrypting what only you can see…");
    const clear = await this.userDecrypt(
      handles.map((handle) => ({ handle, contractAddress: this.address })),
      progress,
    );
    const n = (h: string) => Number(clear[h as `0x${string}`]);
    // Before a rival joins, their "lost" flag does not exist yet (an unset handle): the relayer refuses
    // to decrypt it, so only decrypt the flags that exist and read the missing one as "not lost".
    const set = (sh as string[]).filter((h) => h !== ZERO);
    const status = set.length
      ? await whenGranted(() => this.fhe.publicDecrypt(set), progress)
      : { clearValues: {} as Clear };
    const lost = (i: number) => sh[i] !== ZERO && Boolean(status.clearValues[sh[i] as `0x${string}`]);
    const rivalLost = lost(1 - d.side);
    return {
      turn,
      mine: [0, 1].map((m) => ({ r: n(mh[m * 3]), c: n(mh[m * 3 + 1]), s: n(mh[m * 3 + 2]) })),
      hq: { r: n(mh[6]), c: n(mh[7]) },
      view: [0, 1].map((k) => {
        const r = n(vh[k * 2]);
        return r === DEAD ? { r: DEAD, c: DEAD } : { r, c: n(vh[k * 2 + 1]) };
      }),
      lost: lost(d.side),
      down: [rivalLost, rivalLost],
      stake: staked ? n(stakeH) : null,
      intel: [null, null],
    };
  }

  private async userDecrypt(pairs: { handle: string; contractAddress: string }[], progress: Progress): Promise<Clear> {
    const contracts = [this.address, this.embersAddress];
    if (!this.auth) {
      progress("Sign once to decrypt your side for this session…");
      const { publicKey, privateKey } = this.fhe.generateKeypair();
      const start = Math.floor(Date.now() / 1000);
      const eip = this.fhe.createEIP712(publicKey, contracts, start, 1);
      const signature = await this.signer.signTypedData(
        eip.domain,
        { UserDecryptRequestVerification: [...eip.types.UserDecryptRequestVerification] },
        eip.message,
      );
      this.auth = { publicKey, privateKey, signature: signature.replace(/^0x/, ""), start, days: 1 };
    }
    const a = this.auth;
    const unique = [...new Map(pairs.map((p) => [p.handle, p])).values()];
    return whenGranted(
      () => this.fhe.userDecrypt(unique, a.privateKey, a.publicKey, a.signature, contracts, this.user, a.start, a.days),
      progress,
    );
  }
}
