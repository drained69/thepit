// Builds a single self-contained HTML page of practice mode (no wallet features), for sharing.
// Usage: node scripts/build-single.mjs <out.html>
/* global process, console */
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const out = process.argv[2] ?? "dist-single/thepit.html";
execSync("npx vite build --outDir dist-single-tmp --emptyOutDir", {
  stdio: "inherit",
  env: { ...process.env, VITE_PRACTICE_ONLY: "1" },
});
const dir = "dist-single-tmp";
const html = readFileSync(join(dir, "index.html"), "utf8");
const assets = readdirSync(join(dir, "assets"));
const css = assets
  .filter((f) => f.endsWith(".css"))
  .map((f) => readFileSync(join(dir, "assets", f), "utf8"))
  .join("\n");
const entry = html.match(/<script type="module" crossorigin src="\/assets\/([^"]+)"/)[1];
const js = readFileSync(join(dir, "assets", entry), "utf8").replace(/<\/script/g, "<\\/script");
const title = html.match(/<title>.*?<\/title>/)[0];
const desc = html.match(/<meta name="description"[^>]*>/)?.[0] ?? "";
const body = html
  .split(/<body[^>]*>/)[1]
  .split("</body>")[0]
  .replace(/<script[\s\S]*?<\/script>/g, "");
const page = `${title}\n${desc}\n<style>\n${css}\n</style>\n${body.trim()}\n<script type="module">\n${js}\n</script>\n`;
writeFileSync(out, page);
console.log(`wrote ${out} (${(page.length / 1024).toFixed(0)} KB)`);
