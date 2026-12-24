import { describe, expect, it } from "vitest";
import { checkPackage, fileStem, httpsUrl, packageUrl, packageVersion } from "./fwsc";
import { fakePackage } from "./fixtures";


describe("checkPackage", () => {
  it("accepts a package header", () => {
    expect(checkPackage(fakePackage())).toEqual({ ok: true });
  });

  it("refuses other files", () => {
    const bad = fakePackage();
    bad[5]! ^= 1;
    expect(checkPackage(bad).ok).toBe(false);
    expect(checkPackage(new Uint8Array(100)).ok).toBe(false);
    expect(checkPackage(new Uint8Array(9 << 20)).ok).toBe(false);
  });
});

describe("helpers", () => {
  it("reads Hub package versions", () => {
    expect(packageVersion("felucca", "fw/felucca-1.7.0.fwsc")).toBe("1.7.0");
    expect(packageVersion("x0x", "https://h/fw/x0x-1.1.0+abc123.fwsc")).toBe("1.1.0");
    expect(packageVersion("x0x", "fw/other-1.fwsc")).toBeNull();
  });

  it("only allows https", () => {
    expect(httpsUrl("fw/a.fwsc", "https://thefirmwarehub.com/")).toBe("https://thefirmwarehub.com/fw/a.fwsc");
    expect(httpsUrl("javascript:alert(1)")).toBeNull();
    expect(httpsUrl("http://example.com/a")).toBeNull();
    expect(httpsUrl(42)).toBeNull();
  });

  it("fetches packages over https or from the page's own origin", () => {
    expect(packageUrl("https://h/a.fwsc", "http://localhost:5173/")).toBe("https://h/a.fwsc");
    expect(packageUrl("http://localhost:5173/firmware/a.fwsc", "http://localhost:5173/")).toBe("http://localhost:5173/firmware/a.fwsc");
    expect(packageUrl("/firmware/a.fwsc", "http://localhost:5173/x/")).toBe("http://localhost:5173/firmware/a.fwsc");
    expect(packageUrl("http://evil.example/a.fwsc", "http://localhost:5173/")).toBeNull();
    expect(packageUrl("http://h/a.fwsc", undefined)).toBeNull();
    expect(packageUrl("javascript:alert(1)", "https://agallant.github.io/vaver/")).toBeNull();
  });

  it("names files", () => {
    expect(fileStem("C:\\fw\\Felucca-1.7.fwsc")).toBe("Felucca-1.7");
    expect(fileStem("/x/y.FWSC")).toBe("y");
  });
});
