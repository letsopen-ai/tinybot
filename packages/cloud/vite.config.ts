import { resolve } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

const persistStatePath = process.env.TINYBOT_PERSIST_STATE?.trim();

export default defineConfig({
  // The web app is built separately by @tinybot/web; Vite copies its output
  // into the Worker's static assets.
  publicDir: resolve(import.meta.dirname, "../web/dist"),
  plugins: [
    cloudflare(persistStatePath ? { persistState: { path: persistStatePath } } : {}),
  ],
});
