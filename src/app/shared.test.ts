import { describe, expect, it } from "vitest";
import { kindOf, linkIn } from "./shared";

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
});
