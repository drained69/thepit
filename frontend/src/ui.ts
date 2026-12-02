// Small DOM helpers shared by every module: element lookup, the chronicle and the busy overlay.

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** 0x1234…abcd */
export const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

/** Appends a line to the chronicle (the game log). */
export function log(text: string, kind: "" | "good" | "bad" | "gold" = "") {
  const li = document.createElement("li");
  li.textContent = text;
  if (kind) li.className = kind;
  const list = $("log");
  list.append(li);
  list.scrollTop = list.scrollHeight;
}

/** Shows the busy overlay with a message, or hides it with null. Backends report progress through this. */
export function busy(msg: string | null) {
  $("busy").classList.toggle("hidden", msg === null);
  if (msg) $("busyText").textContent = msg;
}
