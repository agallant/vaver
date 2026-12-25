import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DONKEY_VERSION, ownFirmware } from "./own";

describe("ownFirmware", () => {
  it("serves Donkey's package from the app's own path, with its release for an FM-1", () => {
    const [donkey] = ownFirmware("/vaver/pr-preview/pr-17/", "https://agallant.github.io/vaver/pr-preview/pr-17/?x=1");
    if (!donkey) throw new Error("no Donkey entry");
    expect(donkey.package).toBe(`https://agallant.github.io/vaver/pr-preview/pr-17/firmware/donkey-${DONKEY_VERSION}.fwsc`);
    expect(donkey.install).toBe(`https://github.com/agallant/vaver/releases/tag/donkey-v${DONKEY_VERSION}`);
    expect(donkey).toMatchObject({ id: "donkey", version: DONKEY_VERSION, license: "BSD-3-Clause" });
    expect(donkey.byo).toBeUndefined();
  });

  // A release takes two PRs: one sets firmware/donkey/VERSION (merging it releases that version),
  // then one ships the released package. So the app's version can trail VERSION, never lead it.
  it("ships its package, of a version no newer than firmware/donkey/VERSION", () => {
    const parts = (v: string) => v.split(".").map(Number);
    const newer = (a: number[], b: number[]) => {
      for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
      return false;
    };
    const released = readFileSync(new URL("../../firmware/donkey/VERSION", import.meta.url), "utf8").trim();
    expect(DONKEY_VERSION).toMatch(/^\d+\.\d+(\.\d+)?$/);
    expect(newer(parts(DONKEY_VERSION), parts(released))).toBe(false);
    expect(existsSync(new URL(`../../public/firmware/donkey-${DONKEY_VERSION}.fwsc`, import.meta.url))).toBe(true);
  });
});
