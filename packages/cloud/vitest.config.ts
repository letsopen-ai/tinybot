import path from "node:path";
import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      // Tests never call a real provider, AI Gateway, or Cloudflare account.
      remoteBindings: false,
      miniflare: {
        assets: {
          directory: path.resolve(import.meta.dirname, "./test/fixtures/assets"),
        },
        bindings: {
          SESSION_SIGNING_KEY: ["test", "session", "signing", "key"].join("-"),
          CONNECTOR_MASTER_KEY: ["test", "connector", "master", "key"].join("-"),
          CUSTOM_API_KEY: ["test", "custom", "api", "key"].join("-"),
          UPDATE_FEED_URL: "off",
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
  },
});
