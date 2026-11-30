# ThePit

**A fog-of-war strategy game where even the developer can't see the map.**

Built on the Zama Protocol (FHEVM) for the Zama Developer Program, Season 5: Confidential Gaming.

**Live on Sepolia:**

| Contract                      | Address                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| ThePit (solo)                 | [`0xA3a7A1b757ED3c9a591AC192dAF4463cf92E5E31`](https://sepolia.etherscan.io/address/0xA3a7A1b757ED3c9a591AC192dAF4463cf92E5E31) |
| ThePitDuel (player vs player) | [`0x39c2E98423fd961B13950967c425927bA0ea120f`](https://sepolia.etherscan.io/address/0x39c2E98423fd961B13950967c425927bA0ea120f) |
| Embers (ERC-7984 token)       | [`0x2dE0149476A9fA51DdE98751189833f813d3600A`](https://sepolia.etherscan.io/address/0x2dE0149476A9fA51DdE98751189833f813d3600A) |

Verified live: `test/ThePitSepolia.ts` plays a full encrypted turn on Sepolia (start, sealed stake, orders, resolution,
user and public decryption) with real gas of 10.7M (`startGame`), 5.8M (`commitOrders`) and 10.9M (`resolve`), all under
the 16,777,216 per-transaction cap.

_Hosted game link, video and X thread: added once published._

You command two armies and hide a throne in a 6×6 pit. Every position, every strength and every decision is an FHE
ciphertext on Sepolia. You only ever see your own units and the enemies standing next to them. Capture the enemy throne
to win.

There are two ways to play:

- **Duel (player vs player):** two people who don't trust each other or anyone else. Each seals encrypted orders every
  turn, and the contract resolves both at once. There is no game server and no referee, and neither player can read the
  other's side, not even the developer. Fog of war between strangers used to need a trusted server; FHE replaces it.
- **Solo (against the House):** two encrypted warlords with encrypted randomness, each hiding its throne somewhere in a
  3×3 zone and keeping a guard at home, plus scouting, difficulty levels and an on-chain Hall of Fame.

## For judges

**Try it in this order:**

1. **No wallet, about a minute.** Open the site, press **Practice (no wallet)** and play a few turns. The rules dialog
   opens on your first visit.
2. **Solo on Sepolia.** Press **Play on Sepolia**. Each turn is two transactions (about a minute), and you sign one
   message per session so your own armies can be decrypted for you.
3. **Duel.** Press **Duel a rival (Sepolia)**, copy the invite link and open it in a second browser profile with another
   wallet. Each turn is one transaction per player.

**How ThePit maps to the judging criteria:**

| Criterion              | ThePit                                                                                                                                                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Confidentiality**    | The game cannot exist without it. Every position, strength, order, wager and warlord decision is a ciphertext. Vision is computed under FHE and released only to its owner through the ACL. Two strangers can play fog of war with no server and no referee. |
| **Game Design & Fun**  | Simultaneous sealed orders, decoys that look exactly like real armies, bluffing, sealed wagers, scouting as a paid gamble, three difficulty levels, a Hall of Fame. The difficulty curve was tuned on 20,000 simulated games per setting.                    |
| **Playability & UX**   | A browser board with keyboard controls, fading "last seen" marks, a chronicle of every turn, and a reveal of the whole map at the end. Duels need one transaction per player per turn; stalling forfeits after 15 minutes.                                   |
| **Ease of Onboarding** | Practice with no wallet, a first-visit rules dialog, free embers from a faucet (claimed automatically on your first stake), and invite links for duels.                                                                                                      |

**What is checked, and how:** 29 contract tests on Zama's mock, including differential tests of every encrypted turn
against plain rules. End-to-end scripts run real games over JSON-RPC and drive the shipped frontend clients. CI runs on
every push. See "Check it without trusting the UI" below.

## Duel mode: fog of war with no trusted server

`contracts/ThePitDuel.sol`. The creator hides a throne in the bottom half and shares an invite link (`?duel=ID`); the
rival joins and hides theirs in the top half.

- **Sealed simultaneous orders.** Each player commits encrypted orders. The **second** commit moves every army, fights
  every battle, checks both thrones and computes both players' vision in the same transaction (13.3M HCU, 4.8M gas).
  That makes one transaction per player per turn, and nobody can react to the other's move.
- **Private by construction.** Each player can decrypt only their own armies, throne and view. Tests prove the rival and
  outsiders are refused.
- **Sealed wagers (ERC-7984).** Each player may stake embers before the first orders. You never learn how much your
  rival risked. The winner receives both stakes as one encrypted transfer, and a draw refunds them.
- **No stalling.** Each turn has a 15-minute deadline. A player who stops sealing orders forfeits; if neither seals, the
  duel is a draw. A forfeit claim must carry a KMS-signed proof that neither throne has fallen yet, so a player who has
  already lost cannot wait out the clock to steal the win.
- **Proven result, then the fog lifts.** `finish` verifies the KMS signatures on the two public "lost" flags, settles
  the wagers, records wins, losses and draws per address, and makes both sides public.
- **Exactly checked.** Duels have no randomness, so the test suite replays random duels against a plaintext model and
  compares every army, throne flag and both players' views after every turn.

## Why this game can't exist on a transparent chain

| On a normal chain                                        | In ThePit                                                                                                                              |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Fog of war is fake: anyone can read the map from storage | Positions are `euint8` ciphertexts. Vision is computed homomorphically and granted to you alone through the ACL                        |
| A decoy army (strength 0) is visible as a decoy          | Strength is encrypted, so a decoy looks exactly like a real army until it fights                                                       |
| Bots are scripts you can read and exploit                | Each warlord's temper comes from `FHE.randEuint8` and its moves are computed on encrypted state. Nobody can predict it                 |
| The result needs trusted reporting                       | Win and loss flags are public FHE values. `finish` verifies the Zama KMS signatures on-chain before recording the outcome              |
| Bets are public, so others can copy or front-run them    | Your stake is an encrypted ERC-7984 transfer. Only you can see the amount, and the payout is encrypted too                             |
| Paying for information leaks what you bought             | Scouting charges, checks visibility and reveals strength under encryption. You are charged only if the foe is in sight and you can pay |
| Spectating means exposing everything                     | A friend can watch your exact fog of war through Zama's ACL user-decryption delegation, and never the House                            |

When the game ends the fog lifts. Every hidden value becomes publicly decryptable and the UI shows where the House
really was.

## Modes and progression

- **Difficulty** (public, chosen at start): Easy, Normal or Hard sets how often the warlords hunt your throne (0–1, 1–2
  or 2–3 times in 4). Each warlord's exact temper is still drawn with encrypted randomness and stays hidden.
- **Hall of Fame** (on-chain): every proven outcome updates `statsOf(player)`, and victories enter a top-10
  `hallOfFame()` ranked hardest first, then fewest turns. Only outcomes verified by KMS signatures in `finish` reach it.
  In practice mode the board is kept in your browser.
- **Memory of shadows:** the UI keeps a fading "?" where you last saw each enemy, for 3 turns. It is client-side only;
  the chain never tells you where they went.
- **How to play:** a short rules dialog opens on your first visit and stays available from the header.

## How a turn works

Each turn is two transactions, so each stays under the 20M HCU per-transaction limit.

1. **`commitOrders`**: your two encrypted orders (hold, N, S, W, E) plus the warlords' encrypted moves. They chase your
   throne 1/4 or 2/4 of the time and wander otherwise.
2. **`resolve`**: battles, then throne captures, then vision.
   - **Battles:** armies on the same cell fight. The stronger side survives with the difference; a tie kills both.
   - **Throne captures:** a decoy cannot capture.
   - **Vision:** a foe is visible only if it stands within one cell, diagonals included, of a living army of yours.

Measured FHE cost (from `npx hardhat test`, using Zama's HCU table):

| Transaction    | HCU (cap 20,000,000) | Depth (cap 5,000,000) |
| -------------- | -------------------- | --------------------- |
| `startGame`    | 1,932,064            | 285,000               |
| `commitOrders` | 8,668,776            | 367,034               |
| `resolve`      | 14,203,224           | 1,480,000             |
| `placeStake`   | 736,032              | 519,000               |
| `scout`        | 859,128              | 480,000               |

Gas: the heaviest transaction (`resolve`) measures about 5.1M gas in the mock, well under the 16,777,216 per-transaction
cap that EIP-7825 (Fusaka) enforces on Sepolia. The test suite checks every transaction against both limits.

## Embers: the confidential economy (ERC-7984)

`contracts/Embers.sol` is an ERC-7984 confidential token built on OpenZeppelin Confidential Contracts. Every balance and
every transfer amount is encrypted.

- **Faucet:** `claim()` gives 100 EMB once per address.
- **Sealed stake:** call `placeStake(gameId, encryptedAmount)` before your first turn (maximum 50). It needs
  `embers.setOperator(thePit, until)` first. A Victory pays 3×, surviving 30 turns refunds the stake, and a Defeat keeps
  it. If your balance is too low, ERC-7984 moves 0 instead of reverting, so even a failed stake reveals nothing.
- **Scouting:** `scout(gameId, foe)` costs 5 EMB and grants you the true strength of a foe currently in sight, as a
  snapshot from that turn. Price, payment check and reveal are all FHE: `select(seen, 5, 0)`, then
  `eq(paid, 5) && seen`, then `select(ok, strength, UNKNOWN)`.
- **Bankroll:** the deploy script mints 1,000,000 EMB to ThePit to cover payouts.

## Spectator mode (ACL delegation)

A player calls `ACL.delegateForUserDecryption(friend, thePit, expiry)`; the UI's **Let a friend watch** button does this
for 24 hours. The friend opens **Watch a friend's game** and decrypts the player's view with a delegated user-decryption
request. The friend sees exactly what the player sees and nothing of the House. This is covered by a test and needs no
change to the game contract.

## Try it

### 1. Practice in the browser (no wallet, about a minute)

```bash
cd frontend && npm install && npm run dev
```

| Do                                                                                                                    | See                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Open http://localhost:5173, click a cell in the bottom half, drag the slider to 8 / 4, press **Practice (no wallet)** | Your throne ♛ and two armies, **A** and **B**. Only the cells next to them are lit; the rest is fog         |
| Press `1`, then `↑`, then `Enter`, a few times                                                                        | Army A marches north. Red **?** markers appear when a House army is next to you. Its strength stays unknown |
| Keep playing until you win or lose, then press **Prove the outcome & lift the fog**                                   | Every House army with its true strength, both warlord thrones, and a chronicle of what really happened      |

Practice runs the same rules in plain JavaScript and is **not private**. It exists so the game can be learned without a
wallet.

### 2. Play on Sepolia (the real, encrypted game)

```bash
npm install
npx hardhat vars set MNEMONIC        # a wallet that holds Sepolia ETH
npx hardhat vars set INFURA_API_KEY
npx hardhat deploy --network sepolia # prints: ThePit contract: 0x…
cd frontend && VITE_PIT_ADDRESS=0x… VITE_DUEL_ADDRESS=0x… npm run dev
```

| Do                                                       | See                                                                                                                     |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Press **Play on Sepolia** and approve the wallet prompts | The Zama relayer SDK loads. `startGame` sends your throne and strengths encrypted                                       |
| Approve the one-time signature                           | It authorises user decryption for this session. Your armies appear, decrypted for your wallet only                      |
| Seal a turn                                              | Two transactions: `commitOrders`, then `resolve`. After that the board shows only what the ACL lets your wallet decrypt |
| Finish the game                                          | `finish` checks the KMS-signed outcome on-chain. The House's secrets become public and the board reveals them           |

You can also pass the contract address in the URL: `http://localhost:5173/?pit=0x…`. To host the game on GitHub Pages,
run the **Deploy frontend to Pages** workflow (setup steps are in [SUBMISSION.md](SUBMISSION.md)). CI runs the contract
tests and the frontend build on every push.

### 3. Check it without trusting the UI

```bash
npm install
npm test                                                  # mock FHEVM: 29 tests (solo + duel), about 3 minutes
npx hardhat test test/ThePitSepolia.ts --network sepolia  # one real encrypted turn on Sepolia
npm run balance                                           # 20k simulated games per strategy
```

**End to end over JSON-RPC.** Start a local node with Zama's FHEVM mock and deploy (`npx hardhat node`, then
`npx hardhat deploy --network localhost`), then run `npm run e2e:local`. It does three things:

1. **Checks the bindings.** Every contract call written in the frontend (`frontend/src/chain.ts`, `duel.ts`) must exist
   in the compiled contracts with the same signature and return types.
2. **Plays real games.** A full solo game (stake, scouting, proven finish, payout, Hall of Fame) and a full two-wallet
   duel (wagers, sealed turns, proven finish, pot payout, records).
3. **Runs the shipped frontend clients.** The real `DuelBackend` and `SepoliaBackend` drive a duel from both sides,
   including the invite, an open duel, and a duel that ends while a player waits, plus a solo game watched by a
   delegated spectator. Hardhat's `fhevm` object stands in for the browser SDK, since it has the same API.

The mock suite contains:

- **A differential test.** It plays random games turn by turn and compares the encrypted contract against a plaintext
  copy of the rules (`test/ThePit.ts`, `resolveModel`). Your moves, battles, throne captures and vision must match
  exactly. Warlord moves must be legal single steps.
- **ACL tests.** Neither the player nor a stranger can decrypt any House value, and a stranger cannot decrypt your
  armies.
- **An end-to-end test.** It plays to the end, proves the outcome with a KMS-signed public decryption and checks that
  the revealed thrones match the hidden state. A forged outcome is rejected.
- **HCU checks.** Every transaction is checked against the 20M total and 5M depth limits.
- **Embers tests.** Faucet, private balances, stake clamping, the silent zero-transfer when underfunded, payouts for
  each outcome, scouting a visible foe versus an unseen one, and the operator requirement.
- **A spectator test.** Delegated decryption works only after delegation and never reaches the House.
- **Difficulty and Hall of Fame tests.** Each level's temper range, out-of-range rejection, per-player stats for every
  proven outcome, and the ranking order.
- **A gas check.** Every transaction must stay under the 16,777,216 per-transaction gas cap (EIP-7825).

The balance simulator (`scripts/balance.mjs`, with `AGG_BASE=0|1|2` for the difficulty) mirrors the contract. Over
20,000 games per row, a blind scripted raider that sweeps every cell of both 3×3 throne zones (no vision, no scouting)
does this:

| Difficulty | Raid 12 + decoy | Raid 8 + guard 4 | Raid 6 + guard 6 | Turtle at home |
| ---------- | --------------- | ---------------- | ---------------- | -------------- |
| Easy       | 46% win         | 57% win          | 55% win          | never wins     |
| Normal     | 25% win         | 43% win          | 43% win          | never wins     |
| Hard       | 12% win         | 27% win          | 28% win          | never wins     |

Each warlord keeps one real army (strength 3–6) home as a guard, so sweeping its zone means fighting through it. A
player who uses vision, the fading "last seen" marks and scouting should do better.

## Repository

| Path                        | What                                                                                                  |
| --------------------------- | ----------------------------------------------------------------------------------------------------- |
| `contracts/ThePit.sol`      | The game: encrypted state, warlord brain, battles, vision, sealed stakes, scouting, KMS-proved finish |
| `contracts/ThePitDuel.sol`  | Player-vs-player duels: sealed simultaneous orders, sealed wagers, timeouts, proven finish            |
| `test/ThePitDuel.ts`        | Duel tests: differential model, privacy between players, wagers, forfeits, turn limit, cancel         |
| `test/ThePitDuelSepolia.ts` | One real duel turn on Sepolia between two of your accounts                                            |
| `contracts/Embers.sol`      | ERC-7984 confidential game token with a faucet                                                        |
| `test/ThePit.ts`            | Mock-mode tests: differential model, ACL privacy, end-to-end, HCU budget                              |
| `test/ThePitSepolia.ts`     | One real encrypted turn on Sepolia                                                                    |
| `deploy/deploy.ts`          | `hardhat-deploy` script                                                                               |
| `scripts/balance.mjs`       | Plaintext balance simulator                                                                           |
| `frontend/`                 | Vite + TypeScript UI. `src/chain.ts` (Zama relayer SDK + ethers), `src/practice.ts` (practice rules)  |

## Zama tooling map

| Zama tool                                                                                  | Where ThePit uses it                                                        |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `@fhevm/solidity` 0.11.1: `euint8`/`euint64`/`ebool` and arithmetic, comparisons, `select` | All game logic, warlord brain, vision, stake and scout math                 |
| `FHE.randEuint8` (on-chain encrypted randomness)                                           | Warlord thrones, spawns, strengths, temper and every warlord move           |
| ACL: `allow`, `allowThis`, `allowTransient`                                                | Per-player vision, private armies, handing amounts to the token contract    |
| Encrypted inputs with proofs (`externalEuint8/64`)                                         | Throne, strengths, orders and stake                                         |
| User decryption (EIP-712)                                                                  | The player reads their own board, intel, stake and balance                  |
| Delegated user decryption (`ACL.delegateForUserDecryption`)                                | Spectator mode                                                              |
| Public decryption with on-chain `FHE.checkSignatures`                                      | Status flags, the KMS-proved `finish`, and the fog lifting                  |
| OpenZeppelin Confidential Contracts 0.5.3 (ERC-7984), built with Zama                      | Embers token, sealed stakes, scout payments, payouts                        |
| `@fhevm/hardhat-plugin` and `@fhevm/mock-utils`                                            | Mock network, `debugger` for the differential test, `computeTransactionHCU` |
| `@zama-fhe/relayer-sdk`                                                                    | Browser encryption, user, delegated and public decryption on Sepolia        |
| Zama Hardhat template, `ZamaEthereumConfig`                                                | Project base and Sepolia protocol addresses                                 |

Considered but not adopted, and why:

| Tool                                                           | Decision                                                                                                                                                                                                  |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@fhevm/solidity` 0.13.x                                       | Adds `FHE.isIn` and `FHE.sum`, which ThePit does not need. OpenZeppelin Confidential Contracts 0.5.3 pins 0.11.1 as its peer dependency, and the Sepolia addresses are identical in both, so 0.11.1 stays |
| `@zama-fhe/sdk` / `@fhevm/sdk` (successors to the relayer SDK) | Planned migration once ThePit has run against live Sepolia. The 0.4.1 API is what the official template and the test mock implement                                                                       |
| `@fhevm/hardhat-plugin-v3`, `@fhevm/forge`                     | Hardhat 3 and Foundry variants. ThePit stays on the template's Hardhat 2 stack                                                                                                                            |
| cUSDT / `ERC7984ERC20Wrapper`                                  | ThePit accepts any ERC-7984 token in its constructor, so it could stake cUSDT instead of Embers. Embers keeps the demo free                                                                               |

### Compiling behind a firewall

Hardhat downloads `solc` from binaries.soliditylang.org. If that host is blocked, compile with the solc-js build from
npm:

```bash
SOLCJS=1 npx hardhat test
```

## Status and limits

- Unaudited hackathon code. Do not use it with real funds.
- The contract and mock tests are complete. The Sepolia flow (`chain.ts`, `ThePitSepolia.ts`) follows Zama's documented
  SDK API but still needs a run against the live network: deploy, then run the Sepolia test.
- A Sepolia turn takes two transactions plus decryption, so expect roughly a minute per turn.
- Stakes are against the House bankroll. On testnet this is play money; anything beyond that would need legal review.
- `@zama-fhe/relayer-sdk` 0.4.1 is the version Zama's Hardhat template pins. npm now marks it deprecated in favour of
  `@zama-fhe/sdk`; moving to that is a follow-up.

## License

BSD-3-Clause-Clear, inherited from Zama's template (`LICENSE`). Zama's libraries are patented, and commercial use of
Zama technology requires a license from Zama.
