// Collects GitHub stats for the catalog's firmwares (stars, when each repository was made, its
// latest release, or its latest push without one) so the library can sort by popularity and recency. Run daily by
// .github/workflows/catalog-stats.yaml, which publishes the file on the catalog-stats branch; the
// app reads it from there. It needs a token (GH_TOKEN) for GitHub's GraphQL API.
//
//   GH_TOKEN=… node scripts/catalog-stats.mjs <out.json>
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const HUB = "https://thefirmwarehub.com/catalog.json";
const NAME = /^[\w.-]+$/;
const BATCH = 50;
// Firmware the app lists itself, outside both catalogs (src/firmware/own.ts): Donkey lives here.
const OWN = ["agallant/vaver"];

/** "owner/name" (lower case) for a GitHub repository URL or an "owner/name" string. */
export function repoKey(value) {
  if (typeof value !== "string") return null;
  const m = /^(?:https:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/#?].*)?$/.exec(value);
  return m && NAME.test(m[1]) && NAME.test(m[2]) ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

/** The repositories of the bundled catalog's and the Hub's firmwares. */
export function reposIn(catalog, hub) {
  const keys = new Set(OWN);
  for (const f of catalog?.firmwares ?? []) {
    const k = repoKey(f?.repo);
    if (k) keys.add(k);
  }
  for (const h of Array.isArray(hub?.firmwares) ? hub.firmwares : []) {
    const k = repoKey(h?.repo) ?? repoKey(h?.site);
    if (k) keys.add(k);
  }
  return [...keys].sort();
}

/** One GraphQL query for a batch of repositories (names already checked against NAME). */
export function batchQuery(keys) {
  const fields = "stargazerCount createdAt pushedAt latestRelease { publishedAt }";
  const parts = keys.map((k, i) => {
    const [owner, name] = k.split("/");
    return `r${i}: repository(owner: "${owner}", name: "${name}") { ${fields} }`;
  });
  return `query { ${parts.join(" ")} }`;
}

const day = (iso) => (typeof iso === "string" && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null);

/** [stars, created, updated] per repository, from a batch's answer; missing repositories are left out. */
export function readBatch(keys, data) {
  const out = {};
  keys.forEach((k, i) => {
    const r = data?.[`r${i}`];
    const created = day(r?.createdAt);
    const updated = day(r?.latestRelease?.publishedAt) ?? day(r?.pushedAt);
    if (!r || !Number.isInteger(r.stargazerCount) || !created || !updated) return;
    out[k] = [r.stargazerCount, created, updated];
  });
  return out;
}

async function graphql(query, token) {
  const r = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query }),
  });
  if (!r.ok) throw new Error(`GraphQL: ${r.status} ${await r.text()}`);
  // A repository that is gone or private comes back null with an error; the rest still answer.
  // No data at all (a rate limit, say) fails the run, so yesterday's file stays published.
  const body = await r.json();
  if (!body?.data) throw new Error(`GraphQL: ${JSON.stringify(body?.errors ?? body)}`);
  return body.data;
}

async function main() {
  const out = process.argv[2];
  const token = process.env.GH_TOKEN;
  if (!out || !token) throw new Error("usage: GH_TOKEN=… node scripts/catalog-stats.mjs <out.json>");
  const catalog = JSON.parse(readFileSync(new URL("../public/catalog.json", import.meta.url), "utf8"));
  const hub = await fetch(HUB).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  // Without the Hub's list its firmware would lose its stats, so keep the published file instead.
  if (!hub) throw new Error("The Hub's catalog could not be read; the published stats stay as they are.");
  const keys = reposIn(catalog, hub);
  const repos = {};
  for (let i = 0; i < keys.length; i += BATCH) {
    const batch = keys.slice(i, i + BATCH);
    Object.assign(repos, readBatch(batch, await graphql(batchQuery(batch), token)));
  }
  if (Object.keys(repos).length < keys.length / 2) throw new Error(`only ${Object.keys(repos).length} of ${keys.length} repositories answered`);
  writeFileSync(out, `${JSON.stringify({ generated: new Date().toISOString().slice(0, 10), repos })}\n`);
  console.log(`${Object.keys(repos).length} of ${keys.length} repositories`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
