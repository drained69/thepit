# Submitting ThePit to Zama Season 5: Confidential Gaming

## The rules

These come from Zama's
[Season 5 post](https://www.zama.org/post/zama-developer-program-mainnet-season-5-confidential-gaming) as quoted by
other entrants. Re-read the post and the form before you submit, in case anything changed.

|               |                                                                                                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deadline      | **December 14, 2026, 23:59 AoE** (Anywhere on Earth, UTC−12)                                                                                                     |
| Network       | Sepolia testnet                                                                                                                                                  |
| Submit at     | https://forms.zama.org/zama-developer-program-mainnet-season-5-confidential-gaming                                                                               |
| Form asks for | the contract address and the GitHub repo                                                                                                                         |
| Also required | a working demo on a website, a 3-minute video pitch by a real person (AI video or voice is not considered), and a thread or article on X introducing the project |
| Judged on     | Gameplay and UX · Confidentiality design · Fairness · Functionality · Demo quality · Code quality                                                                |
| Process       | a Zama committee picks a top 10, then a community vote on those 10                                                                                               |
| Prizes        | 5,000 cUSDT: 2,500 / 1,500 / 1,000                                                                                                                               |
| Key dates     | community vote opens Dec 1 · deadline Dec 14 · winners Dec 18–31                                                                                                 |

The community vote means your X thread matters: it is where voters will find you.

## Status

| Requirement                  | Status                                                                  |
| ---------------------------- | ----------------------------------------------------------------------- |
| Smart contracts              | Done: `ThePit`, `ThePitDuel`, `Embers`, 30 tests, end-to-end checks, CI |
| Frontend                     | Done: solo, duel, lobby, spectator; played end to end in Chromium       |
| Documentation                | Done: `README.md` (judging criteria mapped in "For judges")             |
| Sparring bot                 | Done: GitHub Actions workflow with the `BOT_PRIVATE_KEY` secret         |
| Deployed on Sepolia          | Done: live addresses in `README.md`; solo and duel turns verified live  |
| Source verified on Etherscan | Done: all three contracts                                               |
| Demo on a website            | Done: https://www.trythepit.xyz (HTTPS), smoke-tested against Sepolia   |
| 3-minute video, real person  | **To do (you):** script below                                           |
| X thread                     | **To do (you):** draft below                                            |
| Form submitted               | **To do (you):** last step                                              |

## Steps

### 1. Deploy to Sepolia

You need a wallet with Sepolia ETH. About 0.3 ETH covers the deploy and plenty of turns.

```bash
npx hardhat vars set PRIVATE_KEY
npx hardhat vars set SEPOLIA_RPC_URL   # any Sepolia RPC, e.g. https://ethereum-sepolia-rpc.publicnode.com
npx hardhat deploy --network sepolia
```

Use `PRIVATE_KEY` for a wallet's private key, or `MNEMONIC` for a 12-word phrase instead. For the duel smoke test in
step 3, also set `PRIVATE_KEY_2` to a second funded wallet. These values stay in Hardhat's variable store on your
computer, never in the repo.

Write down the three printed addresses: `Embers contract`, `ThePit contract` and `ThePitDuel contract`.

### 2. Verify the source on Etherscan (done for the live contracts)

```bash
npx hardhat vars set ETHERSCAN_API_KEY
npx hardhat verify --network sepolia <EMBERS_ADDRESS> <YOUR_DEPLOYER_ADDRESS>
npx hardhat verify --network sepolia <THEPIT_ADDRESS> <EMBERS_ADDRESS>
npx hardhat verify --network sepolia <THEPITDUEL_ADDRESS> <EMBERS_ADDRESS>
```

### 3. Run the live smoke tests

The duel test plays as `PRIVATE_KEY` and `PRIVATE_KEY_2`, so both wallets need some Sepolia ETH.

```bash
npx hardhat test test/ThePitSepolia.ts --network sepolia
npx hardhat test test/ThePitDuelSepolia.ts --network sepolia
```

### 4. Put the game on www.trythepit.xyz (GitHub Pages)

1. **DNS**, at the registrar where you bought trythepit.xyz:

   | Type  | Host / Name | Value                 |
   | ----- | ----------- | --------------------- |
   | CNAME | `www`       | `drained69.github.io` |
   | A     | `@`         | `185.199.108.153`     |
   | A     | `@`         | `185.199.109.153`     |
   | A     | `@`         | `185.199.110.153`     |
   | A     | `@`         | `185.199.111.153`     |

   The `www` record serves the site; the four `A` records make `trythepit.xyz` (no www) redirect to it. Remove any
   parking or "URL forwarding" records the registrar added for `@` or `www`.

2. In the repository: Settings → Pages → Build and deployment → Source: **GitHub Actions**.
3. Same page → **Custom domain**: `www.trythepit.xyz` → Save. Wait for the DNS check to pass (minutes to an hour), then
   tick **Enforce HTTPS**.
4. Actions → **Deploy frontend to Pages** → Run workflow. After that, every push to the default branch republishes it.
   The site plays the live Sepolia contracts. (Only if you redeploy the contracts: set the Actions variables
   `PIT_ADDRESS` and `DUEL_ADDRESS` to the new addresses.)
5. Optional: verify the domain for your GitHub account (profile Settings → Pages → Add a domain) so nobody else can
   claim it on GitHub.

The repository must be public for a free Pages site, and judges need to read the code anyway.

### 4b. Keep the sparring bot online (so a judge alone can duel)

1. Make a fresh throwaway wallet and send it about 0.05 Sepolia ETH. Never use a wallet that holds real funds.
2. Settings → Secrets and variables → Actions → **Secrets** → New repository secret: `BOT_PRIVATE_KEY` = that wallet's
   private key.
3. Actions → **Sparring bot** → Run workflow. It runs in five-hour shifts on a schedule from then on; open the game,
   then **Join an open duel** → **Find open duels**, and the bot's duel should be listed.

### 5. Play it once yourself

On the hosted site: one solo game on Sepolia (try a stake and a scout), then a duel against a second wallet (open the
invite link in another browser profile). Then fill in the **Live** line at the top of `README.md` with the three
addresses and the site link.

### 6. Record the video, post the thread, submit the form

Script and thread are below. Submit with the ThePitDuel address as the main contract (list all three if the form
allows), the GitHub link, the site link, the video link and the X thread link.

## Pitch video script (3 minutes)

Record it yourself, on camera or with your own voice over the screen. Use two browser windows (two wallets) side by side
for the duel.

> **[0:00, face to camera]** Hi, I'm \_\_\_. This is ThePit, a strategy game where nobody can see the map: not my
> opponent, not a server, not even me, the developer.
>
> **[0:15, the problem]** Every strategy game with fog of war has a secret: somebody can see everything. On a normal
> blockchain, it's everyone, because the map sits in public storage. Off-chain, it's the game server, and you have to
> trust it. ThePit removes that trust.
>
> **[0:35, two windows, each with its own fog]** This is a duel. Each of us hid a throne and two armies. Every position
> and every strength is encrypted with Zama's FHEVM. My window shows my side; my opponent's window shows theirs. Neither
> of us can decrypt the other's, and the contract only ever works on ciphertexts.
>
> **[1:00, both seal orders]** Every turn we both seal encrypted orders. When the second order lands, the contract moves
> every army, fights every battle and works out what each of us can see, without decrypting anything. That red question
> mark is an enemy next to my army. It might be a real army, or a decoy with zero strength. On-chain they look exactly
> the same, so bluffing really works.
>
> **[1:30, the wager]** We each staked embers, an ERC-7984 confidential token. I don't know how much my opponent risked.
> The winner gets both stakes in one encrypted transfer.
>
> **[1:50, throne falls, finish, the fog lifts]** When a throne falls, the Zama KMS signs the result, the contract
> checks that proof on-chain, pays the winner and records the result. Then the fog lifts for both of us, and you can see
> where everything really was.
>
> **[2:15, solo mode]** Playing alone, you face two warlords. Their behaviour comes from encrypted on-chain randomness,
> so you can't read their code and predict them. You can pay to scout an enemy's true strength, and the price, the
> payment and the reveal all happen under encryption. There are three difficulty levels and an on-chain Hall of Fame.
>
> **[2:40, onboarding]** Playing alone? Open the lobby and join the sparring bot's duel. A friend can even watch your
> game through Zama's access delegation, seeing exactly your fog and nothing more.
>
> **[2:50, face to camera]** No server, no referee, sealed simultaneous moves, and every encrypted turn tested against
> plain rules. ThePit: a game that can only exist with FHE. Thanks!

## X thread (draft)

> **1/** ThePit: a fog-of-war strategy game where nobody can see the map. Not your opponent, not a server, not even the
> developer. Built on @zama_fhe FHEVM for Season 5: Confidential Gaming. ▶️ https://www.trythepit.xyz
>
> **2/** On a normal chain, fog of war is fake: the map sits in public storage. Off-chain you have to trust the server.
> In ThePit every army position and strength is an FHE ciphertext, and battles resolve without decryption.
>
> **3/** Duel a friend: you both seal encrypted orders each turn, and the contract resolves them simultaneously. Decoys
> look exactly like real armies. Wagers are sealed ERC-7984 transfers, and you never learn your rival's stake.
>
> **4/** Results are proven with Zama KMS signatures checked on-chain, then the fog lifts and you see everything. Solo
> mode adds warlords driven by encrypted randomness, paid scouting and an on-chain Hall of Fame.
>
> **5/** Play solo, or join an open duel from the lobby. Code, tests and docs: https://github.com/drained69/thepit.
> Video: <video link>

## If a judge asks "why FHE?"

- **Fog of war:** without encryption, anyone can read every unit from storage, or the server can.
- **Duels:** two strangers need a referee who sees both sides. Here the contract is the referee and it sees only
  ciphertexts.
- **Decoys:** they only work if strength is truly hidden.
- **Warlords:** a bot whose state and randomness are public can be predicted and exploited.
- **Wagers and scouting:** amounts and purchases would leak strategy if they were public.
- **The outcome:** it is proven by KMS signatures checked on-chain, with no trusted server.
