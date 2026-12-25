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

  it("is the released version, and the app ships its package", () => {
    const released = readFileSync(new URL("../../firmware/donkey/VERSION", import.meta.url), "utf8").trim();
    expect(DONKEY_VERSION).toBe(released);
    expect(existsSync(new URL(`../../public/firmware/donkey-${DONKEY_VERSION}.fwsc`, import.meta.url))).toBe(true);
  });
});
