// Page chrome around the game: the rules dialog, the fog in the hero, the nav, and the live-contracts table.
import { ARENA_ADDRESS, PIT_ADDRESS, SEPOLIA } from "./config";
import { LOCAL } from "./fhe";
import { startHero } from "./hero";
import { state } from "./state";
import { $, short } from "./ui";

export function setupPage() {
  const help = $<HTMLDialogElement>("help");
  /** Whether the visitor has seen the rules, so the first-visit dialog never repeats what they already opened. */
  let helpSeen = false;
  const remember = () => {
    helpSeen = true;
    try {
      localStorage.setItem("thepit.seenHelp", "1");
    } catch {
      /* storage unavailable: remembered for this page only */
    }
  };
  document.querySelectorAll<HTMLElement>("[data-help]").forEach(
    (b) =>
      (b.onclick = () => {
        remember();
        help.showModal();
      }),
  );
  startHero($<HTMLCanvasElement>("heroFog"));
  const nav = $("nav");
  const onScroll = () => nav.classList.toggle("scrolled", scrollY > 40);
  addEventListener("scroll", onScroll, { passive: true });
  onScroll();
  const where = (a: string) =>
    LOCAL
      ? `<code>${short(a)}</code> · local node`
      : `<a href="https://sepolia.etherscan.io/address/${a}">${short(a)}</a> · Sepolia`;
  for (const [row, addr] of [
    ["row-pit", PIT_ADDRESS],
    ["row-duel", ARENA_ADDRESS],
  ] as const) {
    if (!addr || !/^0x[0-9a-fA-F]{40}$/.test(addr)) continue;
    $(row).querySelector("td.addr")!.innerHTML = where(addr);
    $(row).querySelector(".pill")!.outerHTML = '<span class="pill ok">live</span>';
  }
  if (!LOCAL && PIT_ADDRESS === SEPOLIA.pit) $("embersAddr").innerHTML = where(SEPOLIA.embers);
  // Open the rules on a first visit only once the player scrolls to the board, not over the landing page.
  try {
    if (!localStorage.getItem("thepit.seenHelp")) {
      const seen = new IntersectionObserver(
        ([e]) => {
          if (!e.isIntersecting) return;
          seen.disconnect();
          if (!helpSeen && !help.open && !state.backend) help.showModal();
          remember();
        },
        { threshold: 0.3 },
      );
      seen.observe($("board"));
    }
  } catch {
    /* storage unavailable: skip the first-visit dialog */
  }
}
