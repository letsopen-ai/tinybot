import { resolve } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// Keep the pre-rebrand variable working for existing local scripts; new
// setup uses TINYBOTS_PERSIST_STATE.
const persistStatePath = (
  process.env.TINYBOTS_PERSIST_STATE ?? process.env.TINYBOT_PERSIST_STATE
)?.trim();

export default defineConfig({
  // The web app is built separately by @tinybots/web; Vite copies its output
  // into the Worker's static assets.
  publicDir: resolve(import.meta.dirname, "../web/dist"),
  plugins: [
    cloudflare(persistStatePath ? { persistState: { path: persistStatePath } } : {}),
  ],
});
