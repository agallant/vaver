import { defineConfig } from "vitest/config";
import { VitePWA } from "vite-plugin-pwa";
import { fileURLToPath } from "node:url";

// BASE_PATH comes from CI ("/vaver/", "/vaver/pr-preview/pr-N/"); "/" locally.
const base = normalizeBase(process.env.BASE_PATH);
const sha = process.env.BUILD_SHA ?? "dev";
const label = process.env.BUILD_LABEL ?? "local";

function normalizeBase(value: string | undefined): string {
  if (!value) return "/";
  const trimmed = value.replace(/^\/+|\/+$/g, "");
  return trimmed ? `/${trimmed}/` : "/";
}

export default defineConfig({
  base,
  define: {
    __BUILD_SHA__: JSON.stringify(sha),
    __BUILD_LABEL__: JSON.stringify(label),
  },
  // The app's one page: fm1-base (firmware/donkey/base) has pages of its own, which are not Vaver's.
  optimizeDeps: { entries: ["index.html"] },
  server: { watch: { ignored: [fileURLToPath(new URL("./firmware/", import.meta.url)) + "**"] } },
  build: {
    target: "es2022",
    // The emulator core is a WebAssembly file of its own; nothing else is large.
    assetsInlineLimit: (file) => (file.endsWith(".wasm") ? false : undefined),
  },
  worker: { format: "iife" },
  plugins: [
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      includeAssets: ["icons/*.png", "icons/*.svg", "catalog.json"],
      manifest: {
        id: base,
        name: "Vaver: FM-1 emulator",
        short_name: "Vaver",
        description:
          "Play M-VAVE FM-1 firmwares on your phone, tablet or computer, offline. Load them from the community hubs or your own files.",
        start_url: base,
        scope: base,
        display: "standalone",
        orientation: "any",
        background_color: "#0c0d10",
        theme_color: "#0c0d10",
        categories: ["music", "entertainment", "utilities"],
        // Open .fwsc and .syx files from the system (installed app, Chromium on computers), and
        // take them shared from other apps (Android). public/share-target.js receives a share.
        file_handlers: [
          { action: base, accept: { "application/x-fwsc": [".fwsc"], "application/x-sysex": [".syx"] } },
        ],
        share_target: {
          action: `${base}share-target`,
          method: "POST",
          enctype: "multipart/form-data",
          params: {
            title: "title",
            text: "text",
            url: "url",
            files: [
              {
                name: "files",
                accept: [".fwsc", ".syx", "application/octet-stream", "application/x-fwsc", "application/x-sysex", "audio/x-sysex"],
              },
            ],
          },
        },
        launch_handler: { client_mode: ["focus-existing", "auto"] },
        icons: [
          { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,wasm,json,png,svg,webmanifest}"],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        // The live site's worker also controls /pr-preview/…; leave previews alone.
        navigateFallbackDenylist: [/\/pr-preview\//],
        cleanupOutdatedCaches: true,
        importScripts: ["share-target.js"],
      },
    }),
  ],
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
