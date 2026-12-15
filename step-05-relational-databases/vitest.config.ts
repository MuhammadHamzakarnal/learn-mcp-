import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
    }),
  ],
  resolve: {
    alias: {
      "zod/v4": "zod",
    },
  },
  test: {
    testTimeout: 60000,
    hookTimeout: 60000,
  },
});
