// Smoke test of the REAL build against the live Sepolia contracts and Zama's testnet relayer.
//
//   NODE_USE_ENV_PROXY=1 npm run test:live        (frontend/; builds the normal Sepolia site and runs this)
//
// The browser gets a fresh, unfunded wallet, so nothing is ever spent: it proves the page talks to the deployed
// contracts (lobby, Hall of Fame, balances), that Zama's relayer encrypts real inputs, and that a player without
// Sepolia ETH gets a clear message before anything is encrypted or sent. Set LIVE_URL to test a hosted copy instead.
/* global process, console, fetch, window, document, Buffer */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { Contract, JsonRpcProvider, Wallet, hexlify } = require("ethers");
const PIT = process.env.PIT_ADDRESS ?? "0xA3a7A1b757ED3c9a591AC192dAF4463cf92E5E31";

const RPC = process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
const URL_BASE = process.env.LIVE_URL ?? "http://localhost:4180/";
const provider = new JsonRpcProvider(RPC, 11155111, { staticNetwork: true });
const wallet = Wallet.createRandom().connect(provider);

let step = 0;
const ok = (m) => console.log(`  ${String(++step).padStart(2)}. ${m}`);
const lastLogs = async (page, n = 3) => (await page.locator("#log li").allTextContents()).slice(-n);
const idle = (page, timeout = 240_000) => page.locator("#busy").waitFor({ state: "hidden", timeout });

/** The wallet runs in Node: reads go to the Sepolia RPC, signatures use the throwaway key. */
async function walletRequest(method, params = []) {
  switch (method) {
    case "eth_requestAccounts":
    case "eth_accounts":
      return [wallet.address];
    case "eth_chainId":
      return "0xaa36a7";
    case "net_version":
      return "11155111";
    case "wallet_switchEthereumChain":
      return null;
    case "eth_signTypedData_v4": {
      const { domain, types, message } = typeof params[1] === "string" ? JSON.parse(params[1]) : params[1];
      delete types.EIP712Domain;
      return wallet.signTypedData(domain, types, message);
    }
    case "personal_sign":
      return wallet.signMessage(Buffer.from(params[0].slice(2), "hex"));
    case "eth_sendTransaction": {
      const tx = params[0];
      const sent = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: tx.value ?? 0 });
      return sent.hash;
    }
    default:
      return provider.send(method, params);
  }
}

async function main() {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    // The page's own HTTPS calls (Zama relayer, fonts) go through Node, which uses this machine's network setup.
    await context.route(/^https:\/\//, async (route) => {
      const req = route.request();
      try {
        const r = await fetch(req.url(), {
          method: req.method(),
          headers: Object.fromEntries(
            Object.entries(req.headers()).filter(([k]) => !/^(host|content-length)$/.test(k)),
          ),
          body: req.postDataBuffer() ?? undefined,
        });
        const headers = Object.fromEntries(r.headers);
        delete headers["content-encoding"];
        delete headers["content-length"];
        await route.fulfill({ status: r.status, headers, body: Buffer.from(await r.arrayBuffer()) });
      } catch {
        await route.abort();
      }
    });
    await context.exposeFunction("__wallet", async (method, params) => {
      try {
        return { result: await walletRequest(method, params) };
      } catch (e) {
        return {
          error: {
            code: e.code === "INSUFFICIENT_FUNDS" ? -32000 : (e.info?.error?.code ?? -32603),
            message: e.shortMessage ?? e.message,
          },
        };
      }
    });
    await context.addInitScript(() => {
      window.ethereum = {
        on() {},
        removeListener() {},
        async request({ method, params }) {
          const r = await window.__wallet(method, params ?? []);
          if (r.error) throw Object.assign(new Error(r.error.message), r.error);
          return r.result;
        },
      };
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));

    console.log(`\nLive Sepolia smoke test, unfunded wallet ${wallet.address}`);
    await page.goto(URL_BASE);
    await page.locator("#board").scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);
    if (await page.locator("#help").evaluate((d) => d.open)) await page.locator("#help form button").click();
    const mode = await page.locator("#mode").textContent();
    const note = await page.locator("#chainNote").textContent();
    if (/local|demo|practice/i.test(`${mode} ${note}`)) throw new Error(`not the real build: ${mode} / ${note}`);
    ok(`real build loaded: "${note}"`);
    if (await page.locator("#playChain").isDisabled()) throw new Error("Play on Sepolia is disabled");

    await page.locator("#lobby summary").click();
    await page.getByRole("button", { name: "Find open duels" }).click();
    await page.locator("#lobbyList li").first().waitFor({ timeout: 120_000 });
    ok(`lobby read from the live duel contract: "${await page.locator("#lobbyList li").first().textContent()}"`);

    await page.getByLabel("C6").click();
    await page.getByRole("button", { name: "Play on Sepolia" }).click();
    await page
      .locator("#log li")
      .filter({ hasText: /Error|Sepolia ETH|rejected/ })
      .first()
      .waitFor({ timeout: 240_000 });
    await idle(page);
    const said = (await lastLogs(page, 2)).join(" | ");
    ok(`start with no ETH, the player sees: "${said}"`);
    if (await page.locator("#orders").isVisible()) throw new Error("a game started without gas?");
    if (!(await page.locator("#setup").isVisible())) throw new Error("setup panel should come back");
    ok("setup panel is back, nothing lost; the player can fund the wallet and press Play again");

    // Zama's relayer encrypts a real throne + split, and the live contract accepts the proof (a free gas estimate).
    const { createInstance, SepoliaConfig } = await import("@zama-fhe/relayer-sdk/node");
    const fhe = await createInstance({ ...SepoliaConfig, network: RPC });
    const enc = await fhe.createEncryptedInput(PIT, wallet.address).add8(5).add8(2).add8(6).add8(6).encrypt();
    const pit = new Contract(
      PIT,
      ["function startGame(uint8, bytes32, bytes32, bytes32, bytes32, bytes) returns (uint256)"],
      provider,
    );
    const gas = await pit.startGame.estimateGas(1, ...enc.handles.map((h) => hexlify(h)), hexlify(enc.inputProof), {
      from: wallet.address,
    });
    ok(`Zama relayer encrypted a throne and split; the live contract verifies the proof (startGame ≈ ${gas} gas)`);

    const bad = errors.filter((e) => !/favicon/i.test(e));
    if (bad.length) throw new Error(`page errors:\n${bad.join("\n")}`);
    console.log("\nLive Sepolia smoke test OK");
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
