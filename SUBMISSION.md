# Submitting ThePit to Zama Season 5: Confidential Gaming

Deadline: **December 14, 2026**. Rewards: 5,000 cUSDT shared by 3 winners. Games must run on **Sepolia**.

These rules come from Zama's announcement and other entrants' READMEs. Re-read the
[official post](https://www.zama.org/post/zama-developer-program-mainnet-season-5-confidential-gaming) and the form
before you submit, in case anything changed.

## Checklist

- [ ] **Deploy to Sepolia.** You need a wallet with Sepolia ETH; 0.3 ETH covers the deploy and many turns.
      `bash     npx hardhat vars set MNEMONIC     npx hardhat vars set INFURA_API_KEY     npx hardhat deploy --network sepolia     `
      Write down both printed addresses, `Embers contract` and `ThePit contract`.
- [ ] **Verify the source on Etherscan**. Optional, but judges like it:
      `bash     npx hardhat vars set ETHERSCAN_API_KEY     npx hardhat verify --network sepolia <EMBERS_ADDRESS> <YOUR_DEPLOYER_ADDRESS>     npx hardhat verify --network sepolia <THEPIT_ADDRESS> <EMBERS_ADDRESS>     `
- [ ] **Run the live smoke test**: `npx hardhat test test/ThePitSepolia.ts --network sepolia`. It should pass.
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

> **[Face to camera, 10 s]** Hi, I'm \_\_\_. This is ThePit, a strategy game where even I, the developer, can't see the
> map.
>
> **[Screen: the board in fog, 20 s]** You hide a throne and two armies in a pit. Two warlords hide theirs in the
> corners. On a normal blockchain fog of war is fake, because anyone can read the map from storage. In ThePit every
> position and every strength is encrypted with Zama's FHEVM. The contract fights the battles without ever decrypting
> them.
>
> **[Screen: move an army, a red "?" appears, 25 s]** I only see enemies right next to my armies. That vision is
> computed under encryption and released to my wallet alone through Zama's access control. This "?" could be a real
> army, or a decoy with zero strength. On-chain they look identical.
>
> **[Screen: press Scout, 20 s]** If I want to know, I pay 5 embers to scout. Embers are an ERC-7984 confidential token.
> The price, the payment check and the reveal all happen under encryption, so I'm only charged if the enemy is in sight.
>
> **[Screen: the warlords move, 15 s]** The warlords aren't scripts you can read and exploit. Their temper comes from
> Zama's on-chain encrypted randomness, and every move is computed on encrypted state.
>
> **[Screen: stake at setup, 10 s]** You can stake embers on a descent. The amount is sealed: a 3x payout on victory,
> and nobody sees what you bet.
>
> **[Screen: finish, the fog lifts, 20 s]** When the game ends, the Zama KMS signs the result, the contract verifies
> that proof on-chain, and the fog lifts: you finally see where everything really was.
>
> **[Face to camera, 10 s]** Every transaction fits Zama's compute limits, and a differential test checks the encrypted
> contract against plain rules turn by turn. ThePit: a game that can only exist with FHE. Thanks!

## Draft post for X

> ThePit 🕳️: a fog-of-war strategy game where even the developer can't see the map.
>
> Every army position and strength is encrypted on-chain with @zama_fhe FHEVM. Battles resolve without decryption,
> decoys are indistinguishable, the warlords think in ciphertext, and stakes are sealed ERC-7984 transfers.
>
> Built for the Zama Developer Program Season 5: Confidential Gaming. ▶️ <live link> · 💻 <repo link>

## What to say if a judge asks "why FHE?"

- **Fog of war:** without encryption, anyone can read every unit from storage.
- **Decoys:** they only work if strength is truly hidden.
- **Warlords:** a bot whose state and randomness are public can be predicted and exploited.
- **Stakes and scouting:** amounts and purchases would leak strategy if they were public.
- **The outcome:** it is proven by the KMS signatures, checked on-chain, so no trusted server is involved.
