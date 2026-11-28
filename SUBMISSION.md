# Submitting ThePit to Zama Season 5: Confidential Gaming

Deadline: **December 14, 2026**. Rewards: 5,000 cUSDT shared by 3 winners. Games must run on **Sepolia**.

These rules come from Zama's announcement and other entrants' READMEs. Re-read the
[official post](https://www.zama.org/post/zama-developer-program-mainnet-season-5-confidential-gaming) and the form
before you submit, in case anything changed.

## Checklist

- [ ] **Deploy to Sepolia.** You need a wallet with Sepolia ETH; 0.3 ETH covers the deploy and many turns.
      `bash     npx hardhat vars set MNEMONIC     npx hardhat vars set INFURA_API_KEY     npx hardhat deploy --network sepolia     `
      Write down the three printed addresses: `Embers contract`, `ThePit contract` and `ThePitDuel contract`.
- [ ] **Verify the source on Etherscan**. Optional, but judges like it:
      `bash     npx hardhat vars set ETHERSCAN_API_KEY     npx hardhat verify --network sepolia <EMBERS_ADDRESS> <YOUR_DEPLOYER_ADDRESS>     npx hardhat verify --network sepolia <THEPIT_ADDRESS> <EMBERS_ADDRESS>     npx hardhat verify --network sepolia <THEPITDUEL_ADDRESS> <EMBERS_ADDRESS>     `
- [ ] **Run the live smoke tests**: `npx hardhat test test/ThePitSepolia.ts --network sepolia`, then
      `npx hardhat test test/ThePitDuelSepolia.ts --network sepolia`. The duel test plays as the first two accounts of
      your mnemonic, so send some Sepolia ETH to the second account too.
- [ ] **Play one full game in the browser** on Sepolia: `cd frontend && VITE_PIT_ADDRESS=<THEPIT_ADDRESS> npm run dev`.
      Try a stake, a scout and "Let a friend watch" with a second wallet.
- [ ] **Host the frontend**. GitHub Pages works:
  1. In the repo, go to Settings → Pages → Source and choose **GitHub Actions**.
  2. Go to Settings → Secrets and variables → Actions → **Variables** and add `PIT_ADDRESS` = your ThePit address.
  3. Go to Actions → **Deploy frontend to Pages** → Run workflow. The site appears at
     `https://<your-user>.github.io/<repo>/`.
- [ ] **Put the live addresses and site link at the top of `README.md`.**
- [ ] **Record the pitch video.** It must be a real person (you); the script is below.
- [ ] **Post on X** (draft below) with the video or screenshots.
- [ ] **Submit through Zama's form**: the contract address, the GitHub repo, the video and the live link.

## Pitch video script (about 2 minutes)

Record it with two browser windows (two wallets) side by side for the duel part.

> **[Face to camera, 10 s]** Hi, I'm \_\_\_. This is ThePit, a strategy game where nobody can see the map: not my
> opponent, not a server, not even me, the developer.
>
> **[Screen: two windows, each with its own fog, 25 s]** This is a duel between two players. Each of us hid a throne and
> two armies. On a normal blockchain, fog of war is fake: anyone can read the map from storage, so real strategy games
> need a trusted server. Here every position and every strength is encrypted with Zama's FHEVM. My window shows my side.
> My opponent's window shows theirs. Neither of us can decrypt the other.
>
> **[Screen: both seal orders, 25 s]** Every turn we both seal encrypted orders. When the second order arrives, the
> contract moves every army, fights every battle and computes what each of us can see, all without decrypting anything.
> This red "?" is an enemy next to my army. It might be a real army, or a decoy with zero strength. On-chain they look
> identical.
>
> **[Screen: stake field, 15 s]** We each staked embers, an ERC-7984 confidential token. I don't know how much my
> opponent risked. The winner gets both stakes in one encrypted transfer.
>
> **[Screen: throne captured, finish, the fog lifts, 20 s]** When a throne falls, the Zama KMS signs the result, the
> contract verifies that proof on-chain and pays out, and the fog lifts for both of us.
>
> **[Screen: solo mode, warlords, scout, 15 s]** Solo, you face two warlords whose behaviour comes from encrypted
> on-chain randomness, and you can pay to scout an enemy's strength. The price, the payment and the reveal all happen
> under encryption.
>
> **[Face to camera, 10 s]** No trusted server, no referee, sealed simultaneous moves, and a test suite that checks
> every encrypted turn against plain rules. ThePit: a game that can only exist with FHE. Thanks!

## Draft post for X

> ThePit 🕳️: a fog-of-war strategy game where even the developer can't see the map.
>
> Duel a friend with no trusted server: every army, strength and sealed order is encrypted on-chain with @zama_fhe
> FHEVM. Battles resolve without decryption, decoys are indistinguishable, the warlords think in ciphertext, and stakes
> are sealed ERC-7984 transfers.
>
> Built for the Zama Developer Program Season 5: Confidential Gaming. ▶️ <live link> · 💻 <repo link>

## What to say if a judge asks "why FHE?"

- **Fog of war:** without encryption, anyone can read every unit from storage.
- **Decoys:** they only work if strength is truly hidden.
- **Warlords:** a bot whose state and randomness are public can be predicted and exploited.
- **Stakes and scouting:** amounts and purchases would leak strategy if they were public.
- **The outcome:** it is proven by the KMS signatures, checked on-chain, so no trusted server is involved.
