# ThePit

**A fog-of-war strategy game where even the developer can't see the map.**

Built on the Zama Protocol (FHEVM) for the Zama Developer Program, Season 5: Confidential Gaming.

You command two armies and hide a throne in the bottom half of a 6×6 pit. Two warlords (the House) hide their thrones in
the top corners and send their own armies after you. Every position, every strength and every warlord decision is an FHE
ciphertext on Sepolia. You only ever see your own units and the enemies standing next to them. Capture both enemy thrones
to win.

## Why this game can't exist on a transparent chain

| On a normal chain | In ThePit |
| --- | --- |
| Fog of war is fake: anyone can read the map from storage | Positions are `euint8` ciphertexts. Vision is computed homomorphically and granted to you alone through the ACL |
| A decoy army (strength 0) is visible as a decoy | Strength is encrypted, so a decoy looks exactly like a real army until it fights |
| Bots are scripts you can read and exploit | Each warlord's temper comes from `FHE.randEuint8` and its moves are computed on encrypted state. Nobody can predict it |
| The result needs trusted reporting | Win and loss flags are public FHE values. `finish` verifies the Zama KMS signatures on-chain before recording the outcome |

When the game ends the fog lifts. Every hidden value becomes publicly decryptable and the UI shows where the House really
was.

## How a turn works

Each turn is two transactions, so each stays under the 20M HCU per-transaction limit.

1. **`commitOrders`**: your two encrypted orders (hold, N, S, W, E) plus the warlords' encrypted moves. They chase your
   throne 1/4 or 2/4 of the time and wander otherwise.
2. **`resolve`**: battles, then throne captures, then vision.
   - **Battles:** armies on the same cell fight. The stronger side survives with the difference; a tie kills both.
   - **Throne captures:** a decoy cannot capture.
   - **Vision:** a foe is visible only if it stands within one cell, diagonals included, of a living army of yours.

Measured FHE cost (from `npx hardhat test`, using Zama's HCU table):

| Transaction | HCU (cap 20,000,000) | Depth (cap 5,000,000) |
| --- | --- | --- |
| `startGame` | 1,932,064 | 285,000 |
| `commitOrders` | 8,668,776 | 367,034 |
| `resolve` | 14,203,224 | 1,480,000 |

## Try it

### 1. Practice in the browser (no wallet, about a minute)

```bash
cd frontend && npm install && npm run dev
```

| Do | See |
| --- | --- |
| Open http://localhost:5173, click a cell in the bottom half, drag the slider to 8 / 4, press **Practice (no wallet)** | Your throne ♛ and two armies, **A** and **B**. Only the cells next to them are lit; the rest is fog |
| Press `1`, then `↑`, then `Enter`, a few times | Army A marches north. Red **?** markers appear when a House army is next to you. Its strength stays unknown |
| Keep playing until you win or lose, then press **Prove the outcome & lift the fog** | Every House army with its true strength, both warlord thrones, and a chronicle of what really happened |

Practice runs the same rules in plain JavaScript and is **not private**. It exists so the game can be learned without a
wallet.

### 2. Play on Sepolia (the real, encrypted game)

```bash
npm install
npx hardhat vars set MNEMONIC        # a wallet that holds Sepolia ETH
npx hardhat vars set INFURA_API_KEY
npx hardhat deploy --network sepolia # prints: ThePit contract: 0x…
cd frontend && VITE_PIT_ADDRESS=0x… npm run dev
```

| Do | See |
| --- | --- |
| Press **Play on Sepolia** and approve the wallet prompts | The Zama relayer SDK loads. `startGame` sends your throne and strengths encrypted |
| Approve the one-time signature | It authorises user decryption for this session. Your armies appear, decrypted for your wallet only |
| Seal a turn | Two transactions: `commitOrders`, then `resolve`. After that the board shows only what the ACL lets your wallet decrypt |
| Finish the game | `finish` checks the KMS-signed outcome on-chain. The House's secrets become public and the board reveals them |

You can also pass the contract address in the URL: `http://localhost:5173/?pit=0x…`.

### 3. Check it without trusting the UI

```bash
npm install
npm test                                                  # mock FHEVM: 9 tests, about 1 minute
npx hardhat test test/ThePitSepolia.ts --network sepolia  # one real encrypted turn on Sepolia
npm run balance                                           # 20k simulated games per strategy
```

The mock suite contains:

- **A differential test.** It plays random games turn by turn and compares the encrypted contract against a plaintext copy
  of the rules (`test/ThePit.ts`, `resolveModel`). Your moves, battles, throne captures and vision must match exactly.
  Warlord moves must be legal single steps.
- **ACL tests.** Neither the player nor a stranger can decrypt any House value, and a stranger cannot decrypt your armies.
- **An end-to-end test.** It plays to the end, proves the outcome with a KMS-signed public decryption and checks that the
  revealed thrones match the hidden state. A forged outcome is rejected.
- **HCU checks.** Every transaction is checked against the 20M total and 5M depth limits.

The balance simulator (`scripts/balance.mjs`) mirrors the contract. With the shipped settings, turtling at home never wins,
and a blind scripted raider wins about 40–65% of games in about 9–12 turns. A player using vision should do better.

## Repository

| Path | What |
| --- | --- |
| `contracts/ThePit.sol` | The game: encrypted state, warlord brain, battles, vision, KMS-proved finish |
| `test/ThePit.ts` | Mock-mode tests: differential model, ACL privacy, end-to-end, HCU budget |
| `test/ThePitSepolia.ts` | One real encrypted turn on Sepolia |
| `deploy/deploy.ts` | `hardhat-deploy` script |
| `scripts/balance.mjs` | Plaintext balance simulator |
| `frontend/` | Vite + TypeScript UI. `src/chain.ts` (Zama relayer SDK + ethers), `src/practice.ts` (practice rules) |

Built only with Zama tooling: `@fhevm/solidity`, `@fhevm/hardhat-plugin` (mock and Sepolia), `@zama-fhe/relayer-sdk`,
and Zama's Hardhat template.

### Compiling behind a firewall

Hardhat downloads `solc` from binaries.soliditylang.org. If that host is blocked, compile with the solc-js build from npm:

```bash
SOLCJS=1 npx hardhat test
```

## Status and limits

- Unaudited hackathon code. Do not use it with real funds.
- The contract and mock tests are complete. The Sepolia flow (`chain.ts`, `ThePitSepolia.ts`) follows Zama's documented
  SDK API but still needs a run against the live network: deploy, then run the Sepolia test.
- A Sepolia turn takes two transactions plus decryption, so expect roughly a minute per turn.
- `@zama-fhe/relayer-sdk` 0.4.1 is the version Zama's Hardhat template pins. npm now marks it deprecated in favour of
  `@zama-fhe/sdk`; moving to that is a follow-up.

## License

BSD-3-Clause-Clear, inherited from Zama's template (`LICENSE`). Zama's libraries are patented, and commercial use of
Zama technology requires a license from Zama.
