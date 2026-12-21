// Writes public/catalog.json, the firmware list that ships with Vaver, from fm1-emu's list of
// firmwares it has run (MIT; it follows the FM-1 Firmware Hub). The app refreshes it from the
// Hub's live catalog at run time; run this to move the shipped snapshot forward.
//
//   node scripts/catalog.mjs [<fm1-emu commit>]
import { writeFileSync } from "node:fs";

const COMMIT = process.argv[2] ?? "4c1d8817584b15753144f0165f6ee6dcc392055b";
const URL_ = `https://raw.githubusercontent.com/joakimeriksson/fm1-emu/${COMMIT}/web/firmwares.json`;
const FIELDS = [
  "id", "name", "version", "author", "license", "about", "repo", "package", "hub",
  "minMhz", "minMhzPackage", "installer", "manifest", "embedded", "byo", "download",
];

const r = await fetch(URL_);
if (!r.ok) throw new Error(`${URL_}: ${r.status}`);
const source = await r.json();
const firmwares = source.firmwares.map((f) => Object.fromEntries(FIELDS.filter((k) => f[k] !== undefined).map((k) => [k, f[k]])));
const out = {
  source: `fm1-emu ${COMMIT.slice(0, 12)} web/firmwares.json (MIT)`,
  default: source.default ?? "felucca",
  skipped: source.skipped ?? {},
  firmwares,
};
writeFileSync(new URL("../public/catalog.json", import.meta.url), `${JSON.stringify(out)}\n`);
console.log(`${firmwares.length} firmwares`);
