// Renders the PNG icons from public/icons/icon.svg with the browser Playwright drives. Only
// needed after changing icon.svg: the PNGs are committed, so builds do not run this.
//
// Playwright is deliberately not a dependency of the app. Install it on its own, once:
//   npm install --prefix /tmp/vaver-icons playwright
//   npx --prefix /tmp/vaver-icons playwright install chromium
// then run, from the repo:
//   NODE_PATH=/tmp/vaver-icons/node_modules node scripts/icons.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)("playwright");

const svg = readFileSync(new URL("../public/icons/icon.svg", import.meta.url), "utf8");
const out = (name) => new URL(`../public/icons/${name}`, import.meta.url);
// Maskable: full-bleed background, the artwork inside the central 80% safe zone.
const page = (size, maskable) => `<!doctype html><html><body style="margin:0;background:${maskable ? "#16181d" : "transparent"}">
  <div style="width:${size}px;height:${size}px;display:grid;place-items:center">
    <div style="width:${maskable ? size * 0.78 : size}px;height:${maskable ? size * 0.78 : size}px">${svg.replace("<svg ", '<svg width="100%" height="100%" ')}</div>
  </div></body></html>`;

const browser = await chromium.launch();
const tab = await browser.newPage();
for (const [name, size, maskable] of [
  ["icon-192.png", 192, false],
  ["icon-512.png", 512, false],
  ["icon-maskable-512.png", 512, true],
  ["apple-touch-icon.png", 180, true],
]) {
  await tab.setViewportSize({ width: size, height: size });
  await tab.setContent(page(size, maskable));
  writeFileSync(out(name), await tab.screenshot({ omitBackground: !maskable }));
}
await browser.close();
