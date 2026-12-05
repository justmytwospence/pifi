import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";

/**
 * dist/dev/manifest.webmanifest: the manifest the web image serves when PIFI_WEB_FLAVOR=dev
 * (deploy/web.Caddyfile), so an installed dev app is named apart from the main one. Its icons
 * keep their paths: Caddy serves public/dev's under them.
 */
function devManifest(): Plugin {
  let outDir = "dist";
  return {
    name: "pifi-dev-manifest",
    apply: "build",
    enforce: "post",
    configResolved(c) {
      outDir = c.build.outDir;
    },
    closeBundle() {
      const manifest = JSON.parse(readFileSync(join(outDir, "manifest.webmanifest"), "utf8"));
      manifest.name = "PiFi Dev";
      manifest.short_name = "PiFi Dev";
      writeFileSync(join(outDir, "dev", "manifest.webmanifest"), JSON.stringify(manifest));
    },
  };
}

const COORDINATOR = process.env.PIFI_DEV_COORDINATOR ?? "http://127.0.0.1:7400";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      registerType: "autoUpdate",
      injectRegister: "script-defer",
      // globPatterns already precaches public/ icons; avoid duplicate entries.
      includeManifestIcons: false,
      injectManifest: {
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        // The serif's non-Latin subsets load on demand (unicode-range) instead of being precached.
        globIgnores: [
          "**/source-serif-4-{cyrillic,cyrillic-ext,greek,vietnamese}-*.woff2",
          // The dev build's icons are served under the main ones' paths (deploy/web.Caddyfile).
          "dev/**",
        ],
      },
      manifest: {
        name: "PiFi",
        short_name: "PiFi",
        description: "Pi coding sessions, tasks and automations across your hosts",
        display: "standalone",
        start_url: "/",
        scope: "/",
        theme_color: "#0d0e11",
        background_color: "#0d0e11",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
        ],
      },
      devOptions: { enabled: false },
    }),
    devManifest(),
  ],
  server: {
    proxy: {
      "/api": { target: COORDINATOR, changeOrigin: false },
      "/ws": { target: COORDINATOR, ws: true, changeOrigin: false },
      "/adapter-frames": { target: COORDINATOR, changeOrigin: false },
    },
  },
  build: {
    target: "es2022",
    sourcemap: true,
  },
});
