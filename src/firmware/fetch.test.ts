import { describe, expect, it } from "vitest";
import type { CatalogEntry } from "./catalog";
import { fetchPackage, fetchUrl, readLimited, type FetchFn } from "./fetch";

const entry = (over: Partial<CatalogEntry>): CatalogEntry => ({
  id: "x", name: "X", version: "1", author: "", license: "", about: "", repo: "https://github.com/a/x", ...over,
});

function server(routes: Record<string, () => Response>): FetchFn {
  return async (url) => {
    const route = routes[url];
    if (!route) return new Response("missing", { status: 404 });
    return route();
  };
}

describe("fetchPackage", () => {
  it("downloads the catalog's package", async () => {
    const got = await fetchPackage(entry({ package: "https://h/x-1.fwsc" }), server({ "https://h/x-1.fwsc": () => new Response(new Uint8Array([1, 2])) }));
    expect([...got.bytes]).toEqual([1, 2]);
    expect(got.url).toBe("https://h/x-1.fwsc");
  });

  it("follows the Hub to a newer package", async () => {
    const got = await fetchPackage(
      entry({ hub: "x", package: "https://thefirmwarehub.com/fw/x-1.fwsc" }),
      server({
        "https://thefirmwarehub.com/catalog.json": () => Response.json({ firmwares: [{ id: "x", pkg: "fw/x-2.fwsc" }] }),
        "https://thefirmwarehub.com/fw/x-2.fwsc": () => new Response(new Uint8Array([9])),
      }),
    );
    expect(got).toMatchObject({ url: "https://thefirmwarehub.com/fw/x-2.fwsc", version: "2" });
  });

  it("finds the package on an installer page", async () => {
    const got = await fetchPackage(
      entry({ package: "https://a/gone.fwsc", installer: "https://a/install/" }),
      server({
        "https://a/install/": () => new Response('<a href="fw/thing-3.fwsc">x</a> <a href="FM-1.fwsc">stock</a>'),
        "https://a/install/fw/thing-3.fwsc": () => new Response(new Uint8Array([3])),
      }),
    );
    expect(got.url).toBe("https://a/install/fw/thing-3.fwsc");
  });

  it("tries the installer when the package's host cannot be reached", async () => {
    const routes = server({
      "https://a/install/": () => new Response('<a href="thing-4.fwsc">x</a>'),
      "https://a/install/thing-4.fwsc": () => new Response(new Uint8Array([4])),
    });
    const flaky: FetchFn = async (url) => {
      if (url.startsWith("https://down/")) throw new TypeError("Failed to fetch");
      return routes(url);
    };
    const got = await fetchPackage(entry({ package: "https://down/x.fwsc", installer: "https://a/install/" }), flaky);
    expect(got.url).toBe("https://a/install/thing-4.fwsc");
  });

  it("reports a connection failure when no source has the package", async () => {
    const down: FetchFn = async () => { throw new TypeError("Failed to fetch"); };
    await expect(fetchPackage(entry({ package: "https://down/x.fwsc" }), down)).rejects.toThrow(/Could not download/);
  });

  it("explains a missing package", async () => {
    await expect(fetchPackage(entry({ package: "https://a/gone.fwsc" }), server({}))).rejects.toThrow(/no longer where/);
  });
});

describe("limits", () => {
  it("refuses huge files by their length", async () => {
    const r = new Response("x", { headers: { "content-length": String(64 << 20) } });
    await expect(readLimited(r, "u")).rejects.toThrow(/larger than/);
  });

  it("only opens https links", async () => {
    await expect(fetchUrl("http://a/x.fwsc", server({}))).rejects.toThrow(/https/);
  });
});
