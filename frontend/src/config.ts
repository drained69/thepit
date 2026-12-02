// Which contracts this page plays against: the live Sepolia deployment, unless the build or the URL names others.
import { LOCAL } from "./fhe";

/** The live Sepolia deployment, used unless a build or the URL names other contracts. */
export const SEPOLIA = {
  pit: "0xA3a7A1b757ED3c9a591AC192dAF4463cf92E5E31",
  duel: "0x39c2E98423fd961B13950967c425927bA0ea120f",
  embers: "0x2dE0149476A9fA51DdE98751189833f813d3600A",
};
const params = new URLSearchParams(location.search);
// `||`, not `??`: an unset CI variable arrives as an empty string.
/** The solo game contract (ThePit). */
export const PIT_ADDRESS: string | undefined =
  params.get("pit") || (import.meta.env.VITE_PIT_ADDRESS as string | undefined) || (LOCAL ? undefined : SEPOLIA.pit);
/** The duel arena contract (ThePitDuel). */
export const ARENA_ADDRESS: string | undefined =
  params.get("arena") ||
  (import.meta.env.VITE_DUEL_ADDRESS as string | undefined) ||
  (LOCAL ? undefined : SEPOLIA.duel);
/** Set when the page was opened from a duel invite link (?duel=ID). */
export const INVITE: number | undefined = Number(params.get("duel")) || undefined;
