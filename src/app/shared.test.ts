import { describe, expect, it } from "vitest";
import { kindOf, linkIn, sharedLink } from "./shared";

describe("received files and links", () => {
  it("tells banks from firmware by name", () => {
    expect(kindOf("Rhodes.SYX")).toBe("bank");
    expect(kindOf("ogs-1.2.fwsc")).toBe("firmware");
    expect(kindOf("download")).toBe("firmware");
  });

  it("finds the first https link in shared text", () => {
    expect(linkIn("Try this https://example.com/a/fw.fwsc.")).toBe("https://example.com/a/fw.fwsc");
    expect(linkIn("(https://example.com/x)")).toBe("https://example.com/x");
    expect(linkIn("http://example.com/insecure and https://example.com/ok")).toBe("https://example.com/ok");
    expect(linkIn("no link here")).toBeNull();
  });

  it("keeps a shared url field exactly, punctuation and all", () => {
    expect(sharedLink({ url: "https://example.com/fw.fwsc?token=abc!" })).toBe("https://example.com/fw.fwsc?token=abc!");
    expect(sharedLink({ url: "", text: "Get it: https://example.com/fw.fwsc." })).toBe("https://example.com/fw.fwsc");
    expect(sharedLink({ url: "http://example.com/x", text: "nothing" })).toBeNull();
    expect(sharedLink({ title: "https://example.com/t" })).toBe("https://example.com/t");
  });
});
