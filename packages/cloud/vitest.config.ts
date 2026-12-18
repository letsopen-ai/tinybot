import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.test.jsonc" },
      // Tests never call a real provider, AI Gateway, or Cloudflare account.
      remoteBindings: false,
      miniflare: {
        bindings: {
          CONNECTOR_MASTER_KEY: ["test", "connector", "master", "key"].join("-"),
          CUSTOM_API_KEY: ["test", "custom", "api", "key"].join("-"),
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
  },
});
