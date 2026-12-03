// ThePit's page entry: wires the controls to the game flow. The Sepolia and duel clients (with ethers and the
// Zama SDK) load only when a wallet button is used.
import type { SepoliaBackend } from "./chain";
import type { DuelBackend } from "./duel";
import { ARENA_ADDRESS, INVITE, PIT_ADDRESS } from "./config";
import { chainAvailable, onPhone } from "./env";
import { LOCAL } from "./fhe";
import { begin, chronicle, finish, run, seal, showEnded, startOver } from "./game";
import { setupPage } from "./page";
import { render, renderDuelClock, select, setOrder } from "./render";
import { alive, isDuel, state } from "./state";
import type { Difficulty, Order } from "./types";
import { $, busy, log, short } from "./ui";

setupPage();

// Setup: army split and difficulty.
$<HTMLInputElement>("splitRange").oninput = (e) => {
  state.split = Number((e.target as HTMLInputElement).value);
  render();
};
document.querySelectorAll<HTMLButtonElement>("#diffSeg button").forEach((b) => {
  b.onclick = () => {
    state.difficulty = Number(b.dataset.d) as Difficulty;
    render();
  };
});

// Solo on Sepolia (or a local FHEVM node).
// Buttons are disabled only when no contract is configured. A missing wallet is checked again on every click,
// because some wallet extensions inject window.ethereum after this script has run.
$<HTMLButtonElement>("playChain").disabled = !PIT_ADDRESS;
const chainNote = () =>
  chainAvailable(PIT_ADDRESS) ??
  `Every game is encrypted on ${LOCAL ? "a local FHEVM node" : "Sepolia"}: you need a wallet with a little ${LOCAL ? "test" : "Sepolia"} ETH. Contract ${short(PIT_ADDRESS!)}.`;
$("chainNote").textContent = chainNote();
// Late-injecting wallets: refresh the note once they appear (MetaMask also fires ethereum#initialized).
window.addEventListener("ethereum#initialized", () => ($("chainNote").textContent = chainNote()), { once: true });
[500, 1500, 3000].forEach((ms) => setTimeout(() => ($("chainNote").textContent = chainNote()), ms));
/** Explains, in the chronicle and the setup note, why a wallet action cannot start; true when it is blocked. */
function blocked(address: string | undefined): boolean {
  const why = chainAvailable(address);
  if (!why) return false;
  $("chainNote").textContent = why;
  log(why, "bad");
  return true;
}
if (!window.ethereum && onPhone() && !LOCAL) {
  // One tap reopens this exact page (invite links included) inside MetaMask's built-in browser.
  const open = document.createElement("a");
  open.className = "btn primary wide";
  open.href = `https://metamask.app.link/dapp/${location.host}${location.pathname}${location.search}`;
  open.textContent = "Open in MetaMask";
  $("chainNote").after(open);
}

/** Downloads a wallet client on first use. A failed download (flaky network) is reported, never left spinning. */
const loadClient = <T>(load: () => Promise<T>) =>
  run(() => {
    busy("Loading wallet support…");
    return load();
  });

// Duels: invite links, the open-duel lobby, and the duel button.
const duelBtn = $<HTMLButtonElement>("playDuel");
duelBtn.textContent = INVITE ? `Join duel #${INVITE}` : "Duel a rival (Sepolia)";
duelBtn.disabled = !ARENA_ADDRESS;
if (INVITE) {
  requestAnimationFrame(() => $("play").scrollIntoView());
  duelBtn.classList.add("primary");
  // A way out of an invite link (e.g. one whose duel has already started or ended).
  const leave = document.createElement("a");
  const plain = new URL(location.href);
  plain.searchParams.delete("duel");
  leave.href = plain.toString();
  leave.className = "note leave-invite";
  leave.textContent = "Leave this invite";
  duelBtn.after(leave);
  log(`You were invited to duel #${INVITE}. Hide your throne in the top half, then press Join.`, "gold");
}
$("lobbyBtn").onclick = async () => {
  if (blocked(ARENA_ADDRESS)) return;
  const list = $("lobbyList");
  const found = await run(async () => {
    busy("Loading wallet support…");
    const { DuelBackend } = await import("./duel");
    const b = new DuelBackend(ARENA_ADDRESS!);
    await b.connect(busy);
    busy("Looking for open duels…");
    return b.openDuels();
  });
  if (!found) return;
  list.innerHTML = "";
  if (!found.length) {
    const li = document.createElement("li");
    li.className = "muted small";
    li.textContent = "No open duels right now. Open one with “Duel a rival” and share the link.";
    list.append(li);
    return;
  }
  for (const d of found) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    const u = new URL(location.href);
    u.searchParams.set("duel", String(d.id));
    u.searchParams.set("arena", ARENA_ADDRESS!);
    a.href = u.toString();
    a.textContent = `Duel #${d.id}`;
    li.append(a, document.createTextNode(` · opened by ${short(d.creator)}`));
    list.append(li);
  }
};
duelBtn.onclick = async () => {
  if (state.backend || blocked(ARENA_ADDRESS)) return;
  const client = await loadClient(() => import("./duel"));
  if (!client) return;
  const b = new client.DuelBackend(ARENA_ADDRESS!, INVITE);
  void begin(b, async () => {
    await b.connect(busy);
    return b.resume(busy);
  }).then(() => {
    if (state.backend === b && b.duel?.side === 0 && b.duel.status === 0)
      log(`Duel #${b.duel.id} is open. Use "Copy invite link" and send it to your rival.`, "gold");
  });
};
// Start fetching the wallet code as soon as a player shows intent (hover, focus, touch).
const warm = (load: () => Promise<unknown>) => {
  let started = false;
  return () => {
    if (!started) {
      started = true;
      void load().catch(() => (started = false));
    }
  };
};
const warmChain = warm(() => import("./chain"));
const warmDuel = warm(() => import("./duel"));
for (const [id, fn] of [
  ["playChain", warmChain],
  ["watchBtn", warmChain],
  ["playDuel", warmDuel],
] as const) {
  for (const ev of ["pointerenter", "focus", "touchstart"]) $(id).addEventListener(ev, fn, { passive: true });
}

$("playChain").onclick = async () => {
  if (state.backend || blocked(PIT_ADDRESS)) return;
  const client = await loadClient(() => import("./chain"));
  if (!client) return;
  const b = new client.SepoliaBackend(PIT_ADDRESS!);
  void begin(b, async () => {
    await b.connect(busy);
    return b.resume(busy);
  });
};
$("watchBtn").onclick = async () => {
  const who = $<HTMLInputElement>("watchInput").value.trim();
  if (blocked(PIT_ADDRESS)) return;
  if (!/^0x[0-9a-fA-F]{40}$/.test(who)) {
    log("Enter a valid 0x… address to watch.", "bad");
    return;
  }
  if (state.backend) return;
  (document.activeElement as HTMLElement | null)?.blur();
  const client = await loadClient(() => import("./chain"));
  if (!client || state.backend) return;
  const b = new client.SepoliaBackend(PIT_ADDRESS!, who);
  state.backend = b;
  const snap = await run(async () => {
    await b.connect(busy);
    return b.resume(busy);
  });
  if (!snap) {
    state.backend = null;
    render();
    return;
  }
  state.snap = snap;
  state.phase = "watching";
  log(`Watching ${short(who)} at turn ${snap.turn}.`, "gold");
  render();
};
$("refresh").onclick = async () => {
  const b = state.backend as SepoliaBackend;
  const snap = await run(() => b.refresh(busy));
  if (snap) {
    if (state.snap) chronicle(state.snap, snap, [0, 0]);
    state.snap = snap;
    render();
  }
};
$("claim").onclick = async () => {
  const w = await run(() => state.backend!.claim(busy));
  if (w) {
    state.wallet = w;
    log("100 embers claimed. Your balance is encrypted: only you can read it.", "good");
    render();
  }
};
$("friendBtn").onclick = async () => {
  const friend = $<HTMLInputElement>("friendInput").value.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(friend)) {
    log("Enter a valid 0x… address for your friend.", "bad");
    return;
  }
  const ok = await run(async () => {
    await (state.backend as SepoliaBackend).delegate(friend, busy);
    return true;
  });
  if (ok) log(`${short(friend)} can watch your games for 24 h (Zama ACL delegation).`, "good");
};
// "Play on Sepolia", "Open a duel" and "Find a duel" further down the page: go to the setup panel (leaving a
// finished game, or one in progress, which stays saved on-chain) and start what the link names.
document.querySelectorAll<HTMLAnchorElement>("a[data-go]").forEach((a) => {
  a.addEventListener("click", (e) => {
    e.preventDefault();
    if (!$("busy").classList.contains("hidden")) return; // a transaction or decryption is in flight
    const saved = state.phase === "playing" && !INVITE;
    if (state.phase !== "setup") startOver();
    if (saved) log("Your game is saved on-chain: press Play on Sepolia any time to resume it.", "gold");
    $("play").scrollIntoView({ behavior: "smooth" });
    const go = a.dataset.go;
    if (go === "lobby") {
      $<HTMLDetailsElement>("lobby").open = true;
      $("lobbyBtn").click();
    } else $(go === "duel" ? "playDuel" : "playChain").click();
  });
});

// Duels: while you choose, keep "who has sealed" fresh (public reads, nothing decrypted) and count down the
// turn deadline every second. If the rival claims a timeout meanwhile, show the proven result.
let lastPoll = 0;
setInterval(() => {
  if (state.phase !== "playing" || !isDuel() || !$("busy").classList.contains("hidden")) return;
  renderDuelClock();
  if (Date.now() - lastPoll < 10_000) return;
  lastPoll = Date.now();
  const b = state.backend as DuelBackend;
  const before = JSON.stringify(b.duel);
  b.status()
    .then(() => {
      if (state.backend !== b || state.phase !== "playing" || !$("busy").classList.contains("hidden")) return;
      if (b.ended) {
        log("The duel has ended on-chain.", "gold");
        state.phase = "over";
        void finish();
      } else if (JSON.stringify(b.duel) !== before) render();
    })
    .catch(() => undefined); // a missed poll is harmless: the next one retries
}, 1000);

// One browser wallet, several accounts: a tab keeps playing as the account it connected with. If the wallet
// switches, say so before the player seals from the wrong account.
let watchingAccounts = false;
function watchAccounts() {
  const eth = window.ethereum as { on?: (event: string, fn: (accounts: string[]) => void) => void } | undefined;
  if (watchingAccounts || !eth?.on) return;
  watchingAccounts = true;
  eth.on("accountsChanged", (accounts) => {
    const me = state.backend?.user;
    const now = accounts[0];
    if (!me || !now || state.phase === "setup" || now.toLowerCase() === me.toLowerCase()) return;
    log(
      `Your wallet switched to ${short(now)}, but this tab plays as ${short(me)}. Switch back before you seal, or reload the page to play as ${short(now)}.`,
      "bad",
    );
  });
}
watchAccounts();
window.addEventListener("ethereum#initialized", watchAccounts, { once: true });
setTimeout(watchAccounts, 3000);

$("seal").onclick = seal;
$("finish").onclick = finish;
// Page load: if this wallet already trusts the site, show your latest game without any prompt. A finished
// one comes back with its whole map (public once the fog lifts); one in play turns the button into "Resume".
const dismissedKey = (kind: string, address: string, id: number) => `thepit:dismissed:${kind}:${address}:${id}`;
const isDismissed = (key: string) => {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
};
async function restoreOnLoad() {
  const address = INVITE ? ARENA_ADDRESS : PIT_ADDRESS;
  if (!window.ethereum || !address || state.backend || state.phase !== "setup") return;
  try {
    const b = INVITE
      ? new (await import("./duel")).DuelBackend(address, INVITE)
      : new (await import("./chain")).SepoliaBackend(address);
    if (!(await b.connectQuietly()) || state.backend || state.phase !== "setup") return;
    const r = await b.restore();
    if (!r || state.backend || state.phase !== "setup") return; // the player started something meanwhile
    if (r.kind === "playing") {
      const btn = INVITE ? duelBtn : $("playChain");
      btn.textContent = INVITE ? `Resume duel #${r.id} · turn ${r.turn}` : `Resume your game · turn ${r.turn}`;
      return;
    }
    if (!isDismissed(dismissedKey(b.kind, address, b.current))) await showEnded(b, r.snap, r.reveal);
  } catch (e) {
    console.warn("Could not restore the latest game on load:", e); // the setup screen still works
  }
}
setTimeout(() => void restoreOnLoad(), 600); // after wallets that inject late

// "Descend again": a finished game you have seen stays dismissed on reload; an invite page goes back to the
// plain page so the next duel is your own.
$("again").onclick = () => {
  const b = state.backend;
  const address = isDuel() ? ARENA_ADDRESS : PIT_ADDRESS;
  if (b && address && b.current) {
    try {
      localStorage.setItem(dismissedKey(b.kind, address, b.current), "1");
    } catch {
      /* private mode: the result simply shows again on reload */
    }
  }
  if (INVITE) {
    const plain = new URL(location.href);
    plain.searchParams.delete("duel");
    location.href = plain.toString();
  } else startOver();
};

// Keyboard: 1/2 pick an army, arrows and space give orders, Enter seals.
const KEY_ORDER: Record<string, Order> = { ArrowUp: 1, ArrowDown: 2, ArrowLeft: 3, ArrowRight: 4, " ": 0 };
window.addEventListener("keydown", (e) => {
  if (state.phase !== "playing" || !$("busy").classList.contains("hidden")) return;
  if (e.key === "1" || e.key === "2") select(Number(e.key) - 1);
  else if (e.key in KEY_ORDER) {
    e.preventDefault();
    if (alive(state.snap!.mine[state.selected])) setOrder(state.selected, KEY_ORDER[e.key]);
  } else if (e.key === "Enter") {
    // Never let Enter also "click" a focused button (e.g. the hidden Play button: that restarted the game).
    e.preventDefault();
    void seal();
  }
});

render();
if (!INVITE)
  log("Two warlords hide their thrones in the top half. Find them, take them, keep yours. Or duel a human rival.");
