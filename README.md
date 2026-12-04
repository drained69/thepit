<div align="center">

# ThePit

**A fog-of-war strategy game where even the developer can't see the map.**

Every army, throne, order and wager is an FHE ciphertext on Ethereum Sepolia, computed on by the
[Zama Protocol](https://www.zama.org/). Players see only what their own armies can see.

[![CI](https://github.com/drained69/thepit/actions/workflows/ci.yml/badge.svg)](https://github.com/drained69/thepit/actions/workflows/ci.yml)
[![Deploy](https://github.com/drained69/thepit/actions/workflows/pages.yml/badge.svg)](https://github.com/drained69/thepit/actions/workflows/pages.yml)
[![Network: Sepolia](https://img.shields.io/badge/network-Sepolia-6b5bd6)](#live-deployment)
[![Built with Zama FHEVM](https://img.shields.io/badge/built%20with-Zama%20FHEVM-ffd208)](#zama-tooling)
[![License: BSD-3-Clause-Clear](https://img.shields.io/badge/license-BSD--3--Clause--Clear-blue)](LICENSE)

**[Play it at www.trythepit.xyz](https://www.trythepit.xyz/)** · [Contracts](#live-deployment) ·
[For judges](#for-judges) · [How it works](#architecture) · [Run it yourself](#getting-started)

_Zama Developer Program, Season 5: Confidential Gaming_

</div>

<!-- prettier-ignore -->
> [!WARNING]
> This project is not audited, endorsed or operated by Zama. Use at your own risk.

---

## Contents

1. [Overview](#overview)
2. [Live deployment](#live-deployment)
3. [For judges](#for-judges)
4. [How to play](#how-to-play)
5. [Why it needs FHE](#why-it-needs-fhe)
6. [Architecture](#architecture)
7. [Confidentiality model](#confidentiality-model)
8. [FHE cost and limits](#fhe-cost-and-limits)
9. [Zama tooling](#zama-tooling)
10. [Getting started](#getting-started)
11. [Testing and verification](#testing-and-verification)
12. [Project structure](#project-structure)
13. [Command reference](#command-reference)
14. [Limitations](#limitations)
15. [Roadmap](#roadmap)
16. [License](#license)

## Overview

You command two armies and hide a throne in a 6×6 pit. Positions, strengths and orders are encrypted on-chain, and the
contract computes battles and line of sight without ever decrypting them. You see your own units and any enemy standing
next to them. Everything else stays dark. Capture the enemy throne to win.

There are two ways to play:

- **Duel (player vs player).** Two strangers seal encrypted orders each turn and the contract resolves both at once.
  There is no game server, no referee and no trusted party. Neither player can read the other's side, and nor can the
  developer. Until now, fog of war between strangers needed a trusted server; FHE replaces it.
- **Solo (against the House).** Two warlords driven by encrypted on-chain randomness each hide a throne somewhere in a
  3×3 zone and keep a guard at home. Solo adds scouting, three difficulty levels, sealed stakes and an on-chain Hall of
  Fame.

Around the game sit a confidential ERC-7984 token (**Embers**) for stakes and scouting, a spectator mode built on ACL
delegation, and a sparring bot so a lone player always has someone to duel.

## Live deployment

| Contract                       | Sepolia address                                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `ThePit`: solo game            | [`0xA3a7A1b757ED3c9a591AC192dAF4463cf92E5E31`](https://sepolia.etherscan.io/address/0xA3a7A1b757ED3c9a591AC192dAF4463cf92E5E31) |
| `ThePitDuel`: player vs player | [`0x39c2E98423fd961B13950967c425927bA0ea120f`](https://sepolia.etherscan.io/address/0x39c2E98423fd961B13950967c425927bA0ea120f) |
| `Embers`: ERC-7984 token       | [`0x2dE0149476A9fA51DdE98751189833f813d3600A`](https://sepolia.etherscan.io/address/0x2dE0149476A9fA51DdE98751189833f813d3600A) |

All three contracts are source-verified on Etherscan: open the **Contract** tab to read the code and call it.

**Web app:** [www.trythepit.xyz](https://www.trythepit.xyz/), built and deployed by GitHub Actions from this repository.

**Checked live on Sepolia:**

| Check                                                   | Result                                                                                                                            |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `test/ThePitSepolia.ts`: one full solo turn             | Start, sealed stake, orders, resolution, user and public decryption. Gas: `startGame` 10.7M, `commitOrders` 5.8M, `resolve` 10.9M |
| `test/ThePitDuelSepolia.ts`: one duel turn, two wallets | Open, join, both seal, resolve at 10.6M gas. Each player decrypts only their own side; the rival is refused                       |
| `frontend/e2e/live-sepolia.mjs`: the hosted site        | Loads the live contracts, reads the lobby, guides an unfunded wallet, and Zama's relayer encrypts an input the contract accepts   |

Every transaction stays under the 16,777,216 gas cap that EIP-7825 enforces on Sepolia.

_Demo video and X thread: linked here once published._

## For judges

Every game on the site is the real, encrypted game on Sepolia. You need a browser wallet (MetaMask or similar) and a
little Sepolia ETH; a faucet link sits above the board. A rules dialog opens on your first visit.

**Try it in this order:**

1. **Solo.** Press **Play on Sepolia**. Sign one message per session so your armies can be decrypted for you. Each turn
   is two transactions, about a minute in total.
2. **Duel, even on your own.** Open **Join an open duel** and press **Find open duels**. A sparring bot, run around the
   clock by GitHub Actions, keeps a duel waiting. Join it; the bot seals right after you, so each turn resolves at once.
3. **Duel a friend.** Press **Duel a rival (Sepolia)**, send the invite link, and play from a second wallet. Each turn
   costs one transaction per player.
4. **Spectate.** In a solo game, **Let a friend watch** grants a second address your exact view for 24 hours through
   Zama's ACL delegation. The friend uses **Watch a friend's game**.

**How ThePit meets the judging criteria:**

| Criterion                  | ThePit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Gameplay and UX**        | Simultaneous sealed orders, decoy armies indistinguishable from real ones, bluffing, sealed wagers, scouting as a paid gamble, three difficulty levels tuned on 20,000 simulated games each, and a Hall of Fame. Encryption stays out of the player's way: one signature per session, plain-language wallet and relayer messages, automatic retries while Zama's relayer catches up, a live duel clock, and a reload that resumes or replays your game.                                                                                                                                                     |
| **Confidentiality design** | The game breaks if the state is public. Every position, strength, order, wager and warlord decision is a ciphertext; vision is computed under FHE and released to its owner alone through the ACL. With a public map, fog of war, decoys, sealed orders and scouting would all be meaningless. See [Why it needs FHE](#why-it-needs-fhe) and [Confidentiality model](#confidentiality-model).                                                                                                                                                                                                               |
| **Fairness**               | Warlord thrones, spawns, strengths, temper and every warlord move come from `FHE.randEuint8` on-chain: nobody, the developer included, can see or bias them. When a game ends the whole map becomes publicly decryptable, the board shows it to the player, and `finish` checks the Zama KMS signatures on-chain before recording any result or paying out, in solo games and duels alike. Duels have no dice: both players seal before either turn resolves, an over-budget strength split is quietly replaced by an even split under FHE, and a 15-minute turn clock stops a losing player from stalling. |
| **Functionality**          | Live on Sepolia at [www.trythepit.xyz](https://www.trythepit.xyz). Solo games and duels between two wallets have been played to the end on Sepolia, and a live smoke test runs the site against the real contracts and relayer. A sparring bot keeps an open duel so one judge can play a whole round.                                                                                                                                                                                                                                                                                                      |
| **Demo quality**           | A 3-minute pitch recorded by the author: the problem, a solo turn, a duel, and the end-of-game proof.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Code quality**           | 30 contract tests on Zama's mock, including differential tests against a plaintext model of the rules; the real UI played end to end in Chromium with zero axe-core violations; scripted runs of the shipped clients and the bot; lint, typecheck and all tests in CI on every push; NatSpec on the contracts and this README.                                                                                                                                                                                                                                                                              |

**Quality evidence:** 30 contract tests on Zama's mock, including differential tests that replay random games against a
plaintext model of the rules. The real UI is played end to end in Chromium, with zero axe-core accessibility violations.
Scripted end-to-end runs drive the shipped clients and the sparring bot. CI runs all of it on every push; see
[Testing and verification](#testing-and-verification).

## How to play

| Element    | Rule                                                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Board      | 6×6, cells A1 to F6. Solo: you hold the bottom half, the warlords the top. Duel: the creator holds the bottom half, the joiner the top                       |
| Setup      | Hide your throne in your half and split a strength budget of 12 between armies A and B. A 12/0 split makes B a **decoy** that looks exactly like a real army |
| Orders     | Each turn, each army holds or moves one cell north, south, west or east. Orders are sealed (encrypted) and resolved simultaneously                           |
| Battles    | Armies on the same cell fight. The stronger survives with the difference in strength; a tie destroys both                                                    |
| Captures   | An army with strength above 0 on an enemy throne captures it. A decoy cannot capture                                                                         |
| Vision     | You see an enemy only while it stands within one cell, diagonals included, of one of your living armies                                                      |
| Victory    | Solo: take both warlord thrones. Duel: take the rival's throne                                                                                               |
| Defeat     | Your throne is captured, or both your armies fall                                                                                                            |
| Turn limit | 30 turns. Solo: surviving refunds your stake. Duel: a draw refunds both wagers                                                                               |
| Deadline   | Duel only: 15 minutes per turn. A player who stops sealing forfeits; if neither seals, the duel is a draw                                                    |

**Solo extras**

- **Warlords.** Each warlord has a hidden temper drawn with `FHE.randEuint8` that sets how often it hunts your throne.
  Its moves are computed on encrypted state, so even reading the contract does not predict them.
- **Difficulty.** Easy, Normal or Hard (public, chosen at start) sets the temper range (0–1, 1–2 or 2–3): each warlord's
  attacker hunts your throne on 1–2, 2–3 or 3–4 turns in 4, and its guard heads home on 0–1, 1–2 or 2–3.
- **Scouting.** Pay 5 Embers to learn the true strength of an enemy you can currently see. You are charged only if it is
  in sight and you can pay, and nobody else learns what you bought.
- **Stakes.** Stake up to 50 Embers before your first turn. Victory pays 3×, surviving refunds, defeat loses it.
- **Hall of Fame.** Every proven outcome updates `statsOf(player)`. Victories enter a top-10 `hallOfFame()`, ranked by
  difficulty and then by fewest turns.

**Duel extras**

- **Sealed wagers.** Each player may stake up to 50 Embers. You never learn your rival's amount. The winner receives
  both stakes as one encrypted transfer.
- **Lobby and invites.** Open duels are listed in the lobby, and an invite link (`?duel=ID`) opens straight into one.

## Why it needs FHE

| On a transparent chain                                   | In ThePit                                                                                                                                  |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Fog of war is fake: anyone can read the map from storage | Positions are `euint8` ciphertexts. Vision is computed homomorphically and granted to you alone through the ACL                            |
| A decoy (strength 0) is visibly a decoy                  | Strength is encrypted, so a decoy looks like a real army until it fights                                                                   |
| Simultaneous moves need commit-reveal and a second round | Both sealed orders are resolved under FHE in the same transaction that receives the second one. Nothing is ever revealed to resolve a turn |
| Game AI is a script you can read and exploit             | Warlord temper comes from `FHE.randEuint8`, and every warlord move is computed on encrypted state                                          |
| Results need a trusted reporter                          | Win and loss flags are public FHE values. `finish` verifies the Zama KMS signatures on-chain before recording any outcome                  |
| Bets are public, so they can be copied or front-run      | Stakes are encrypted ERC-7984 transfers. Only you see the amount, and the payout is encrypted too                                          |
| Paying for information reveals what you bought           | Scouting charges, checks visibility and reveals strength entirely under encryption                                                         |
| Spectating means exposing the whole game                 | A friend watches your exact fog of war through delegated user decryption, never the House's secrets                                        |

When a game ends, the fog lifts: `finish` makes every hidden value publicly decryptable and the UI shows the whole map.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser (frontend/)"]
    UI["Board and panels<br/>render.ts · game.ts"]
    Clients["Contract clients<br/>chain.ts (solo) · duel.ts (duel)"]
    SDK["Zama relayer SDK<br/>fhe.ts"]
    UI --> Clients --> SDK
  end
  Wallet["Wallet<br/>(EIP-1193)"]
  subgraph Sepolia["Ethereum Sepolia"]
    Pit["ThePit<br/>solo game"]
    Duel["ThePitDuel<br/>duels"]
    Embers["Embers<br/>ERC-7984"]
    ACL["Zama ACL"]
    Pit -- "stakes, scouting, payouts" --> Embers
    Duel -- "wagers, pot" --> Embers
    Pit & Duel -. "allow / allowThis" .-> ACL
  end
  Zama["Zama coprocessor,<br/>KMS and relayer"]
  Bot["Sparring bot<br/>scripts/duel-bot.ts<br/>(GitHub Actions)"]

  Clients -- "transactions" --> Wallet --> Pit & Duel
  SDK -- "encrypt inputs, user and public decryption" --> Zama
  Sepolia <-- "FHE computation, KMS signatures" --> Zama
  Bot -- "joins, seals, finishes" --> Duel
```

### Contracts

| Contract                                               | Responsibility                                                                                                                                    |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`contracts/ThePit.sol`](contracts/ThePit.sol)         | Solo game: encrypted board state, warlord AI with encrypted randomness, battles, vision, sealed stakes, scouting, KMS-proven finish, Hall of Fame |
| [`contracts/ThePitDuel.sol`](contracts/ThePitDuel.sol) | Duels: lobby, sealed simultaneous orders, per-player vision, sealed wagers, turn deadlines and forfeits, KMS-proven finish, win/loss records      |
| [`contracts/Embers.sol`](contracts/Embers.sol)         | ERC-7984 confidential token (OpenZeppelin Confidential Contracts) with a one-time 100 EMB faucet                                                  |

`ThePit` and `ThePitDuel` accept any ERC-7984 token in their constructors. The deploy script mints a 1,000,000 EMB
bankroll to `ThePit` to cover solo payouts.

### A solo turn

Each solo turn is split into two transactions so each stays under the 20M HCU per-transaction limit:

1. **`commitOrders(gameId, o0, o1, proof)`** stores your two encrypted orders and computes the warlords' encrypted
   moves.
2. **`resolve(gameId)`** moves every army, fights battles, checks throne captures, recomputes your vision, and grants
   you decryption rights to your new view.

### A duel turn

```mermaid
sequenceDiagram
  participant A as Player A (browser)
  participant D as ThePitDuel
  participant B as Player B (browser)
  A->>D: commitOrders(id, enc(orders A), proof)
  Note over D: Stored sealed. Nobody can read it
  B->>D: commitOrders(id, enc(orders B), proof)
  Note over D: The second seal resolves the turn under FHE:<br/>moves, battles, captures, both players' vision
  D-->>A: ACL: A may decrypt A's armies and view
  D-->>B: ACL: B may decrypt B's armies and view
  A->>A: user-decrypt own board (EIP-712)
  B->>B: user-decrypt own board (EIP-712)
```

### Finishing a game

The "throne fallen" flags are public FHE values. To end a game, the client asks the Zama relayer to publicly decrypt
them and passes the cleartexts and the KMS signatures to `finish`. The contract checks them with `FHE.checkSignatures`
before settling stakes, updating records and making the hidden state publicly decryptable. A forged outcome is rejected.
A forfeit claim must also prove, with a signed decryption, that neither throne has fallen yet, so a player who has
already lost cannot run out the clock to steal the win.

### Frontend

A dependency-light Vite + TypeScript app ([`frontend/`](frontend/)). The heavy clients (ethers and the Zama SDK) are
split out and load on first use.

| Module                    | Role                                                                                   |
| ------------------------- | -------------------------------------------------------------------------------------- |
| `src/main.ts`             | Entry point: wires the controls to the game flow                                       |
| `src/game.ts`             | Game flow: start or resume, seal orders, scout, finish and prove                       |
| `src/render.ts`           | Board and side panels, drawn from the game state                                       |
| `src/state.ts`            | Game state and pure helpers                                                            |
| `src/page.ts`             | Page chrome: rules dialog, navigation, live-contracts table                            |
| `src/config.ts`           | Contract addresses (live defaults, overridable by build variables or URL)              |
| `src/chain.ts`, `duel.ts` | Contract clients for solo and duels, behind one `Backend` interface (`types.ts`)       |
| `src/fhe.ts`              | Creates the Zama relayer SDK instance, or the local mock for `VITE_FHEVM=local` builds |
| `src/env.ts`              | Wallet environment: network switching, gas pre-check, plain-language errors            |
| `src/hero.ts`, `ui.ts`    | Landing-page fog animation; small DOM helpers                                          |

## Confidentiality model

Who can decrypt what, while a game is in progress:

| Value                                             | You | Rival / stranger | Delegated spectator | Everyone after `finish` |
| ------------------------------------------------- | :-: | :--------------: | :-----------------: | :---------------------: |
| Your armies' positions and strengths, your throne | ✅  |        ❌        |   ✅ (solo only)    |           ✅            |
| Enemies inside your vision                        | ✅  |        ❌        |   ✅ (solo only)    |           ✅            |
| Enemies outside your vision, the House's thrones  | ❌  |        ❌        |         ❌          |           ✅            |
| Warlord temper and moves (solo)                   | ❌  |        ❌        |         ❌          |       ✅ (temper)       |
| Your orders                                       | ✅  |        ❌        |         ❌          |           ❌            |
| Your stake or wager                               | ✅  |        ❌        |   ✅ (solo only)    |           ❌            |
| Your Embers balance                               | ✅  |        ❌        |         ❌          |           ❌            |
| Scouting intel you bought                         | ✅  |        ❌        |   ✅ (solo only)    |           ❌            |
| "Throne fallen" flags                             | ✅  |        ✅        |         ✅          |           ✅            |

Public by design: when each player seals, that a stake or scout happened (never its amount, target or result), the turn
number, the chosen difficulty, and which half of the board each duelist holds.

## FHE cost and limits

Measured by the test suite on Zama's mock with Zama's HCU table (`npx hardhat test` prints this table). Every
transaction is asserted against the 20,000,000 HCU and 5,000,000 depth limits and the 16,777,216 gas cap.

| Transaction                                        |        HCU |     Depth | Gas (mock) | Gas (live Sepolia) |
| -------------------------------------------------- | ---------: | --------: | ---------: | -----------------: |
| `ThePit.startGame`                                 |  3,860,096 |   547,000 |      2.85M |              10.7M |
| `ThePit.commitOrders`                              |  8,666,776 |   367,034 |      3.29M |               5.8M |
| `ThePit.resolve`                                   | 14,203,224 | 1,480,000 |      5.15M |              10.9M |
| `ThePit.placeStake`                                |    736,032 |   519,000 |      0.47M |                  – |
| `ThePit.scout`                                     |  1,925,160 |   626,000 |      1.30M |                  – |
| `ThePitDuel.createDuel`                            |    736,064 |   285,000 |      1.04M |                  – |
| `ThePitDuel.joinDuel`                              |    647,064 |   285,000 |      1.04M |                  – |
| `ThePitDuel.commitOrders` (1st)                    |          0 |         0 |      0.28M |                  – |
| `ThePitDuel.commitOrders` (2nd, resolves the turn) | 13,250,592 | 1,010,032 |      4.77M |              10.6M |

Live gas is higher than mock gas because Sepolia charges for the FHE operations the coprocessor performs. The heaviest
live transaction uses 65% of the gas cap. That budget is why the board is 6×6, with two armies a side and 30 turns.

## Zama tooling

| Zama tool                                                                                 | Where ThePit uses it                                                                   |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `@fhevm/solidity` 0.11.1: `euint8`, `euint64`, `ebool`, arithmetic, comparisons, `select` | All game logic: movement, battles, captures, vision, warlord AI, stake and scout maths |
| `FHE.randEuint8` (on-chain encrypted randomness)                                          | Warlord thrones, spawns, strengths, temper and every warlord move                      |
| ACL: `allow`, `allowThis`, `allowTransient`                                               | Per-player vision, private armies, handing amounts to the token contract               |
| Encrypted inputs with proofs (`externalEuint8`, `externalEuint64`)                        | Thrones, strength splits, orders, stakes and wagers                                    |
| User decryption (EIP-712)                                                                 | Players read their own board, intel, stake and balance                                 |
| Delegated user decryption (`ACL.delegateForUserDecryption`)                               | Spectator mode                                                                         |
| Public decryption with on-chain `FHE.checkSignatures`                                     | Status flags, the KMS-proven `finish`, forfeit claims, and lifting the fog             |
| OpenZeppelin Confidential Contracts 0.5.3 (ERC-7984), built with Zama                     | Embers token, sealed stakes, scout payments, payouts                                   |
| `@zama-fhe/relayer-sdk` 0.4.1                                                             | Browser encryption plus user, delegated and public decryption on Sepolia               |
| `@fhevm/hardhat-plugin`, `@fhevm/mock-utils`                                              | Mock network, `debugger` for the differential tests, `computeTransactionHCU`, local UI |
| Zama Hardhat template, `ZamaEthereumConfig`                                               | Project base and Sepolia protocol addresses                                            |

**Considered and not adopted:**

| Tool                                           | Decision                                                                                                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@fhevm/solidity` 0.13.x                       | Adds `FHE.isIn` and `FHE.sum`, which ThePit does not need. OpenZeppelin Confidential Contracts 0.5.3 pins 0.11.1 as its peer dependency, and the Sepolia addresses are the same |
| `@zama-fhe/sdk` (successor to the relayer SDK) | Planned (see [Roadmap](#roadmap)). 0.4.1 is the version the official template and the Hardhat mock implement, and it is what ThePit has been verified with on Sepolia           |
| `@fhevm/hardhat-plugin-v3`, `@fhevm/forge`     | Hardhat 3 and Foundry variants. ThePit stays on the template's Hardhat 2 stack                                                                                                  |
| cUSDT / `ERC7984ERC20Wrapper`                  | ThePit accepts any ERC-7984 token, so it could stake wrapped stablecoins. Embers keeps the game free to try                                                                     |

## Getting started

### Prerequisites

- Node.js 20 or newer, and npm
- For Sepolia: a wallet with Sepolia ETH (about 0.3 ETH covers a deploy and many turns) and an RPC endpoint

### Install

```bash
git clone https://github.com/drained69/thepit.git thepit && cd thepit
npm install
(cd frontend && npm install)
npm run compile
```

### Run the tests (no network needed)

```bash
npm test          # 30 contract tests on Zama's FHEVM mock, about 3 minutes
npm run lint      # Solidity, TypeScript (contracts, scripts and frontend) and formatting
```

### Play locally against a mock FHEVM node

```bash
npx hardhat node                          # terminal 1: local node with Zama's FHEVM mock
npx hardhat deploy --network localhost    # terminal 2
cd frontend && VITE_FHEVM=local npm run dev
```

Then open http://localhost:5173 with a browser wallet connected to `http://127.0.0.1:8545` (chain ID 31337), using one
of the node's printed test accounts.

### Deploy to Sepolia

Configuration lives in Hardhat's variable store on your machine, never in the repository:

| Variable            | Required | Purpose                                                       |
| ------------------- | -------- | ------------------------------------------------------------- |
| `PRIVATE_KEY`       | yes\*    | Deployer wallet. \*Or `MNEMONIC` for a 12-word phrase         |
| `SEPOLIA_RPC_URL`   | yes\*    | Any Sepolia RPC. \*Or `INFURA_API_KEY` to use Infura          |
| `PRIVATE_KEY_2`     | no       | Second wallet, for the live duel test and as the bot's wallet |
| `ETHERSCAN_API_KEY` | no       | Source verification on Etherscan                              |

```bash
npx hardhat vars set PRIVATE_KEY
npx hardhat vars set SEPOLIA_RPC_URL
npm run deploy:sepolia     # prints the Embers, ThePit and ThePitDuel addresses
```

### Point the frontend at your contracts

The frontend uses the live addresses above by default. To use your own, set them at build time or in the URL:

| Setting                                 | Where                  | Effect                                                    |
| --------------------------------------- | ---------------------- | --------------------------------------------------------- |
| `VITE_PIT_ADDRESS`, `VITE_DUEL_ADDRESS` | `frontend/.env`, build | Solo and duel contracts                                   |
| `VITE_FHEVM=local`                      | build                  | Use a local FHEVM node and Zama's mock instead of Sepolia |
| `VITE_BASE`                             | build                  | Base path when hosting under a sub-path                   |
| `?pit=0x…`, `?arena=0x…`                | URL                    | Override the contracts for one visit                      |
| `?duel=ID`                              | URL                    | Open an invite to duel `ID`                               |

```bash
cd frontend && cp .env.example .env && npm run dev
```

### Host it

The **Deploy frontend to Pages** workflow builds `frontend/` and publishes it to GitHub Pages on every push that changes
it. The custom domain comes from `frontend/public/CNAME`. Setup steps, including DNS, are in
[SUBMISSION.md](SUBMISSION.md).

### Run the sparring bot

The bot keeps one duel open in the lobby, joins other players' open duels, seals right after its rival, claims timeouts,
and finishes games with the KMS proof. It decrypts only its own side, like any player. It plays as `PRIVATE_KEY_2` if
set, otherwise `PRIVATE_KEY`.

```bash
npm run bot
```

To keep it online without a machine, add a repository secret `BOT_PRIVATE_KEY` (a throwaway wallet with a little Sepolia
ETH) and start the **Sparring bot** workflow once from the Actions tab. It runs in five-hour shifts and schedules the
next one itself.

## Testing and verification

| Suite                   | Command                                                        | What it proves                                                                                                                                                                                           |
| ----------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Solo contract tests     | `npm test`                                                     | Differential test against a plaintext model, ACL privacy, KMS-proven finish and forged-outcome rejection, stakes and payouts, scouting, spectator, difficulty, Hall of Fame, HCU and gas limits          |
| Duel contract tests     | `npm test`                                                     | Differential test of both players' views, privacy between players, wagers, forfeits and anti-griefing, draws, cancel, turn limit                                                                         |
| Bindings and full games | `npm run e2e:local`                                            | Every call the frontend makes exists in the compiled ABI. Full solo and duel games over JSON-RPC                                                                                                         |
| Shipped clients         | `npm run e2e:local`                                            | The real `SepoliaBackend` and `DuelBackend` play a duel from both sides, an invite, a mid-wait ending, and a delegated spectator                                                                         |
| Lagging RPC             | `npm run e2e:local`                                            | The solo client still shows the right game and turn when the wallet's RPC answers from a block behind, as load-balanced public nodes do                                                                  |
| Sparring bot            | `npm run e2e:bot`                                              | A player finds the bot in the lobby, joins and plays a full duel to a proven result                                                                                                                      |
| UI end to end           | `cd frontend && npm run test:ui`                               | The real UI in Chromium: solo to the proven finish, a two-browser duel through the lobby with a forfeit win, and a phone-width game. Optional axe-core checks (`AXE_PATH`)                               |
| Live solo turn          | `npx hardhat test test/ThePitSepolia.ts --network sepolia`     | One encrypted solo turn on Sepolia                                                                                                                                                                       |
| Live duel turn          | `npx hardhat test test/ThePitDuelSepolia.ts --network sepolia` | One duel turn between two funded wallets on the live arena                                                                                                                                               |
| Live site               | `cd frontend && npm run test:live`                             | The built (or hosted, with `LIVE_URL`) site against the live contracts and relayer, with an unfunded wallet (spends nothing), or with `LIVE_WALLET_KEY` a funded one that starts a game and seals a turn |
| Balance simulator       | `npm run balance`                                              | 20,000 plaintext games per strategy and difficulty                                                                                                                                                       |

The `e2e:*` and `test:ui` commands need a local node first: `npx hardhat node`, then
`npx hardhat deploy --network localhost`.

**Continuous integration** ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs on every push:

1. Contracts: compile, lint, and the full mock test suite
2. Frontend: type-check and production build
3. UI end to end in Chromium against a local FHEVM node
4. Shipped clients and the sparring bot end to end against a separate local node

**Game balance.** The simulator (`scripts/balance.mjs`) mirrors the contract rules. A blind scripted raider that sweeps
every cell of both throne zones, with no vision and no scouting, wins this often over 20,000 games per cell:

| Difficulty | Raid 12 + decoy | Raid 8 + guard 4 | Raid 6 + guard 6 | Turtle at home |
| ---------- | --------------- | ---------------- | ---------------- | -------------- |
| Easy       | 46%             | 57%              | 55%              | never wins     |
| Normal     | 25%             | 43%              | 43%              | never wins     |
| Hard       | 12%             | 27%              | 28%              | never wins     |

Each warlord keeps one real army home as a guard, so a sweep has to fight through it. A player who uses vision, the
"last seen" marks and scouting does better.

## Project structure

```text
.
├── contracts/
│   ├── ThePit.sol              Solo game against two encrypted warlords
│   ├── ThePitDuel.sol          Player-vs-player duels
│   └── Embers.sol              ERC-7984 confidential token with a faucet
├── deploy/deploy.ts            hardhat-deploy script: Embers, ThePit, ThePitDuel, bankroll
├── test/
│   ├── ThePit.ts               Solo tests on the FHEVM mock
│   ├── ThePitDuel.ts           Duel tests on the FHEVM mock
│   ├── ThePitSepolia.ts        One live solo turn on Sepolia
│   └── ThePitDuelSepolia.ts    One live duel turn on Sepolia
├── scripts/
│   ├── duel-bot.ts             Sparring bot
│   ├── balance.mjs             Plaintext balance simulator
│   └── e2e/                    End-to-end runs against a local node
│       ├── games.ts            ABI bindings check, full solo and duel games
│       ├── frontend-clients.ts The shipped frontend clients, both duel sides and a spectator
│       ├── lagging-rpc.ts      The solo client against an RPC node that lags a block behind
│       ├── bot.ts              A full duel against the bot (run by with-bot.mjs)
│       ├── with-bot.mjs        Starts the bot and runs bot.ts
│       └── lib.ts              Shared helpers
├── frontend/
│   ├── index.html              Landing page and game
│   ├── src/                    App modules (see Architecture → Frontend)
│   ├── public/                 CNAME, social preview image
│   └── e2e/                    Chromium UI test and the live Sepolia smoke test
├── tasks/accounts.ts           `npx hardhat accounts`
├── .github/workflows/
│   ├── ci.yml                  Tests, lint, build and every end-to-end run
│   ├── pages.yml               Builds and publishes www.trythepit.xyz
│   └── sparring-bot.yml        Keeps the sparring bot online
├── hardhat.config.ts
├── SUBMISSION.md               Deployment and submission runbook
└── LICENSE
```

## Command reference

Run from the repository root unless noted.

| Command                                 | Does                                                                      |
| --------------------------------------- | ------------------------------------------------------------------------- |
| `npm run compile`                       | Compile contracts and generate TypeChain bindings                         |
| `npm test`                              | Mock FHEVM test suite                                                     |
| `npm run coverage`                      | Solidity coverage                                                         |
| `npm run lint`                          | solhint, ESLint and Prettier checks                                       |
| `npm run prettier:write`                | Format everything                                                         |
| `npm run chain`                         | Local Hardhat node with the FHEVM mock                                    |
| `npm run deploy:localhost`              | Deploy to the local node                                                  |
| `npm run deploy:sepolia`                | Deploy to Sepolia                                                         |
| `npm run verify:sepolia -- <address> …` | Verify a contract on Etherscan                                            |
| `npm run test:sepolia`                  | Run the live Sepolia tests                                                |
| `npm run e2e:local`                     | Bindings, full games, shipped clients and a lagging RPC on the local node |
| `npm run e2e:bot`                       | A full duel against the sparring bot on the local node                    |
| `npm run bot`                           | Run the sparring bot on Sepolia                                           |
| `npm run balance`                       | Balance simulator                                                         |
| `cd frontend && npm run dev`            | Frontend dev server                                                       |
| `cd frontend && npm run build`          | Type-check and production build                                           |
| `cd frontend && npm run test:ui`        | UI end to end in Chromium (needs the local node)                          |
| `cd frontend && npm run test:live`      | Smoke test against the live contracts                                     |

If `binaries.soliditylang.org` is blocked on your network, prefix any Hardhat command with `SOLCJS=1` to compile with
the solc-js build from npm.

## Limitations

What ThePit does not hide, and what it costs:

- **Speed and size.** FHE is heavy. A solo turn is two transactions, about a minute on Sepolia, and the heaviest uses
  65% of the gas cap. A bigger map would need a turn split across more transactions.
- **Public metadata.** The chain shows _that_ things happen, never _what_: when each player seals, that a stake or scout
  happened (not its amount, target or outcome), and how many turns were played. Each duelist's half of the board is
  public; the throne's cell within it is not.
- **Liveness.** Duels need both players to seal within 15 minutes, or the absent one forfeits. The sparring bot runs on
  a GitHub Actions schedule and is only as available as that schedule and its wallet's gas.
- **House bankroll.** Solo payouts come from the contract's Embers bankroll. On testnet this is play money; anything
  beyond that would need legal review.
- **Unaudited.** This is hackathon code. Do not use it with real funds.

## Roadmap

- Move from `@zama-fhe/relayer-sdk` 0.4.1, which npm marks deprecated, to its successor `@zama-fhe/sdk`
- Larger maps and more armies by splitting resolution across transactions
- Ranked duels with an on-chain rating, and tournaments
- Stakes in wrapped stablecoins through `ERC7984ERC20Wrapper`

## License

**Disclaimer:** This project is not audited, endorsed or operated by Zama. Use at your own risk.

[BSD-3-Clause-Clear](LICENSE), inherited from Zama's FHEVM Hardhat template. Zama's libraries are covered by patents,
and commercial use of Zama technology requires a license from Zama.

Built with the [Zama Protocol](https://docs.zama.org/protocol) and
[OpenZeppelin Confidential Contracts](https://github.com/OpenZeppelin/openzeppelin-confidential-contracts).
