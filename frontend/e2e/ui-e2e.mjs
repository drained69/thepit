// Plays ThePit through the real browser UI, end to end, against a local Zama FHEVM node.
//
//   1. npx hardhat node                                   (repo root)
//   2. npx hardhat deploy --network localhost             (repo root)
//   3. npm run test:ui                                    (frontend/; builds with VITE_FHEVM=local and runs this)
//
// Each browser gets an injected EIP-1193 wallet (window.ethereum) backed by one of the node's unlocked accounts, so
// every click goes through the same code path as MetaMask on Sepolia: encrypted inputs, transactions, the
// one-time decryption signature, user and public decryption.
/* global process, console, fetch, window, document */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)("playwright");

const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const URL_BASE = process.env.UI_URL ?? "http://localhost:4173/";
const deployment = (name) => JSON.parse(readFileSync(`../deployments/localhost/${name}.json`, "utf8")).address;
const PIT = deployment("ThePit");
const DUEL = deployment("ThePitDuel");

let step = 0;
const ok = (m) => console.log(`  ${String(++step).padStart(2)}. ${m}`);
const rpc = async (method, params = []) => {
  const r = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
};

/** A browser page with an injected wallet for the node's account #index. */
async function player(browser, index, label, contextOptions = { viewport: { width: 1280, height: 900 } }) {
  const accounts = await rpc("eth_accounts");
  const account = accounts[index];
  const context = await browser.newContext(contextOptions);
  await context.addInitScript(
    ({ rpcUrl, account }) => {
      let id = 0;
      window.ethereum = {
        isMetaMask: false,
        on() {},
        removeListener() {},
        async request({ method, params }) {
          if (method === "eth_requestAccounts" || method === "eth_accounts") return [account];
          if (method === "wallet_switchEthereumChain") return null;
          const r = await fetch(rpcUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params: params ?? [] }),
          });
          const j = await r.json();
          if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code, data: j.error.data });
          return j.result;
        },
      };
    },
    { rpcUrl: RPC, account },
  );
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(`${label}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${label}: ${m.text()}`));
  return { page, account, errors, context };
}

const turnOf = async (page) =>
  Number(((await page.locator("#turn").textContent()) ?? "").match(/turn (\d+)/)?.[1] ?? -1);
const lastLogs = async (page, n = 4) => (await page.locator("#log li").allTextContents()).slice(-n);
async function idle(page, timeout = 180_000) {
  await page.locator("#busy").waitFor({ state: "hidden", timeout });
}
async function closeHelp(page) {
  // First visit: the rules open when the board scrolls into view. Bring it into view and dismiss them.
  await page.locator("#board").scrollIntoViewIfNeeded();
  try {
    await page.waitForFunction(() => document.querySelector("#help")?.open, null, { timeout: 3000 });
  } catch {
    /* already seen in this browser */
  }
  if (await page.locator("#help").evaluate((d) => d.open)) await page.locator("#help .btn").click();
}
/** Optional audit screenshots of the game card (SHOT_DIR set), plus a page-overflow check every time. */
async function shot(page, name) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (overflow > 0) throw new Error(`${name}: page scrolls sideways by ${overflow}px`);
  if (process.env.AXE_PATH) {
    // Optional accessibility check of each game state (axe-core), e.g. AXE_PATH=node_modules/axe-core/axe.min.js.
    await page.waitForTimeout(700); // let fade-in animations finish, or contrast is measured mid-fade
    await page.addScriptTag({ path: process.env.AXE_PATH });
    const found = await page.evaluate(async () =>
      // eslint-disable-next-line no-undef
      (await axe.run(document, { resultTypes: ["violations"] })).violations.map(
        (v) =>
          `${v.impact} ${v.id} [${v.nodes
            .map((n) => n.target.join(" "))
            .slice(0, 3)
            .join(" | ")}]`,
      ),
    );
    if (found.length) console.log(`      a11y ${name}: ${found.join("; ")}`);
  }
  if (!process.env.SHOT_DIR) return;
  await page.locator(".game").screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` });
}
function failOnErrors(p) {
  const bad = [...p.errors, ...[]].filter((e) => !/favicon/i.test(e));
  if (bad.length) throw new Error(`browser errors:\n${bad.join("\n")}`);
}

async function main() {
  const browser = await chromium.launch();
  try {
    await play(browser);
  } finally {
    await browser.close(); // never leave the browser (and the process) running after a failure
  }
}

async function play(browser) {
  // ---------------------------------------------------------------------------------------------
  console.log("\nSolo through the UI (wallet #2)");
  const solo = await player(browser, 2, "solo");
  const p = solo.page;
  await p.goto(`${URL_BASE}?pit=${PIT}&arena=${DUEL}`);
  await closeHelp(p);
  await p.getByLabel("C6").click();
  await p.locator("#splitRange").fill("8");
  await p.getByRole("radio", { name: "Easy" }).click();
  await p.locator("#stakeInput").fill("10");
  await p.getByRole("button", { name: "Play on Sepolia" }).click();
  await p.locator("#orders").waitFor({ timeout: 240_000 });
  await idle(p);
  ok(`game started: ${await p.locator("#mode").textContent()} · ${await p.locator("#turn").textContent()}`);
  await shot(p, "01-solo-started");
  ok(
    `stake shown ${await p.locator("#stakeShown").textContent()}, balance ${await p.locator("#balance").textContent()} embers`,
  );
  if ((await p.locator("#stakeShown").textContent()) !== "10") throw new Error("stake should be 10");

  let scouted = false;
  for (let t = 0; t < 30; t++) {
    if (await p.locator("#over").isVisible()) break;
    const before = await turnOf(p);
    // Both armies march out and leave the throne open, so the game reaches a proven result quickly.
    await p.keyboard.press("1");
    await p.keyboard.press("ArrowUp");
    await p.keyboard.press("2");
    await p.keyboard.press(t % 2 ? "ArrowLeft" : "ArrowUp");
    await p.keyboard.press("Enter");
    await p.waitForFunction(
      (b) => {
        const m = document.querySelector("#turn")?.textContent?.match(/turn (\d+)/);
        return (m && Number(m[1]) > b) || !document.querySelector("#over")?.classList.contains("hidden");
      },
      before,
      { timeout: 240_000 },
    );
    await idle(p);
    if (!scouted) {
      const btn = p.locator("#scoutBox button:not([disabled])").first();
      if (await btn.count()) {
        const balanceBefore = await p.locator("#balance").textContent();
        await btn.click();
        // Wait for the scout's own result, as a player would (keys are ignored while it runs).
        const report = p.locator("#log li").filter({ hasText: /Scouts report|scouts found nothing/ });
        await report.first().waitFor({ timeout: 240_000 });
        if (/Scouts report/.test((await report.first().textContent()) ?? ""))
          await p.waitForFunction((b) => document.querySelector("#balance")?.textContent !== b, balanceBefore, {
            timeout: 240_000,
          });
        await idle(p);
        scouted = true;
        await shot(p, "02-solo-scouted");
        ok(
          `turn ${await turnOf(p)}: scouted → "${await report.first().textContent()}" · balance ${await p.locator("#balance").textContent()}`,
        );
      }
    }
  }
  ok(`played to turn ${await turnOf(p)}; over panel: "${await p.locator("#overTitle").textContent()}"`);
  await shot(p, "03-solo-over");
  await p.locator("#finish").click();
  await p.locator("#again").waitFor({ timeout: 240_000 });
  await idle(p);
  ok(`finished and proven: "${await p.locator("#overTitle").textContent()}" · ${(await lastLogs(p, 3)).join(" | ")}`);
  ok(
    `board revealed: ${await p.locator(".unit.foe.revealed").count()} House armies and ${await p.locator(".throne.foe").count()} thrones shown`,
  );
  await shot(p, "04-solo-revealed");
  failOnErrors(solo);

  // ---------------------------------------------------------------------------------------------
  console.log("\nDuel through the UI: create, lobby, join, sealed turns, forfeit win (wallets #3 and #4)");
  const A = await player(browser, 3, "alice");
  const B = await player(browser, 4, "bob");
  await A.page.goto(`${URL_BASE}?pit=${PIT}&arena=${DUEL}`);
  await closeHelp(A.page);
  await A.page.getByLabel("B5").click();
  await A.page.getByRole("button", { name: "Duel a rival (Sepolia)" }).click();
  await A.page.locator("#orders").waitFor({ timeout: 240_000 });
  await idle(A.page);
  const duelLine = await A.page.locator(".duel-line").textContent();
  ok(`alice opened a duel: "${duelLine}"`);
  await shot(A.page, "05-duel-open");

  await B.page.goto(`${URL_BASE}?pit=${PIT}&arena=${DUEL}`);
  await closeHelp(B.page);
  await B.page.locator("#lobby summary").click();
  await B.page.getByRole("button", { name: "Find open duels" }).click();
  await B.page.locator("#lobbyList a").first().waitFor({ timeout: 240_000 });
  const lobbyText = await B.page.locator("#lobbyList li").first().textContent();
  ok(`bob's lobby lists: "${lobbyText}"`);
  await shot(B.page, "06-duel-lobby");
  await B.page.locator("#lobbyList a").first().click();
  await B.page.waitForURL(/duel=/);
  await closeHelp(B.page);
  await B.page.getByLabel("E1").click();
  const joinBtn = B.page.locator("#playDuel");
  ok(`invite page shows "${await joinBtn.textContent()}"`);
  await joinBtn.click();
  await B.page.locator("#orders").waitFor({ timeout: 240_000 });
  await idle(B.page);
  ok(`bob joined: "${await B.page.locator(".duel-line").textContent()}"`);
  await shot(B.page, "07-duel-joined");

  for (let t = 0; t < 3; t++) {
    const before = await turnOf(B.page);
    await A.page.keyboard.press("1");
    await A.page.keyboard.press("ArrowUp");
    await A.page.keyboard.press("Enter");
    await A.page.locator("#busyText").filter({ hasText: "Waiting for your rival" }).waitFor({ timeout: 240_000 });
    await B.page.keyboard.press("1");
    await B.page.keyboard.press("ArrowDown");
    await B.page.keyboard.press("Enter");
    for (const pg of [A.page, B.page]) {
      await pg.waitForFunction(
        (b) => Number(document.querySelector("#turn")?.textContent?.match(/turn (\d+)/)?.[1]) > b,
        before,
        { timeout: 240_000 },
      );
      await idle(pg);
    }
    ok(
      `turn ${await turnOf(A.page)} resolved for both: alice sees ${await A.page.locator(".unit.mine").count()} own armies, bob ${await B.page.locator(".unit.mine").count()}`,
    );
  }

  // Alice seals; Bob walks away. After the 15-minute deadline Alice claims the win from the UI.
  await A.page.keyboard.press("Enter");
  await A.page.locator("#busyText").filter({ hasText: "Waiting for your rival" }).waitFor({ timeout: 240_000 });
  await rpc("evm_increaseTime", [16 * 60]);
  await rpc("evm_mine");
  await A.page.getByRole("button", { name: /claim the win/ }).waitFor({ timeout: 240_000 });
  ok("bob missed the deadline: alice's screen offers to claim the win");
  await shot(A.page, "08-duel-claim");
  await A.page.getByRole("button", { name: /claim the win/ }).click();
  await A.page.locator("#again").waitFor({ timeout: 240_000 });
  await idle(A.page);
  ok(`alice: "${await A.page.locator("#overTitle").textContent()}" · ${(await lastLogs(A.page, 2)).join(" | ")}`);
  if ((await A.page.locator("#overTitle").textContent()) !== "Victory") throw new Error("alice should win by forfeit");

  // Bob comes back and tries to play on: his screen must show the proven result instead.
  await B.page.keyboard.press("Enter");
  await B.page.locator("#again").waitFor({ timeout: 240_000 });
  ok(`bob's next move shows the ended duel: "${await B.page.locator("#overTitle").textContent()}"`);
  await shot(A.page, "09-duel-won");
  await shot(B.page, "10-duel-lost");
  if ((await B.page.locator("#overTitle").textContent()) !== "Defeat") throw new Error("bob should see Defeat");
  failOnErrors(A);
  failOnErrors(B);

  // ---------------------------------------------------------------------------------------------
  console.log("\nPhone width (390 px): the page and a game in progress (wallet #5)");
  const phone = await player(browser, 5, "phone", {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const m = phone.page;
  await m.goto(`${URL_BASE}?pit=${PIT}&arena=${DUEL}`);
  if (process.env.SHOT_DIR) await m.screenshot({ path: `${process.env.SHOT_DIR}/11-phone-top.png` });
  await closeHelp(m);
  await shot(m, "12-phone-setup");
  await m.getByLabel("B5").click();
  await m.getByRole("button", { name: "Play on Sepolia" }).click();
  await m.locator("#orders").waitFor({ timeout: 240_000 });
  await idle(m);
  const phoneTurn = await turnOf(m); // reruns on the same node resume this wallet's earlier game
  await m.locator("#armyOrders button[title='north']").first().tap();
  await m.locator("#seal").tap();
  await m.waitForFunction(
    (b) => {
      const t = document.querySelector("#turn")?.textContent?.match(/turn (\d+)/);
      return (t && Number(t[1]) > b) || !document.querySelector("#over")?.classList.contains("hidden");
    },
    phoneTurn,
    { timeout: 240_000 },
  );
  await idle(m);
  await shot(m, "13-phone-playing");
  ok(`on a phone: tapped a move and sealed it → ${await m.locator("#turn").textContent()}, no sideways scrolling`);
  failOnErrors(phone);

  console.log("\nUI end-to-end OK\n");
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
