// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { generateKeyPairSync } from "node:crypto";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Fresh RSA keys for each test run: base64 PKCS#8, which src/keys.ts reads like a PEM.
const testKey = () =>
  generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64");

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          // Test-only values; real secrets come from .dev.vars or `wrangler secret put`.
          SESSION_SECRET: "test-session-secret-0123456789abcdef0123456789",
          RSA_SIGNING_KEY: testKey(),
          RSA_SEALING_KEY: testKey(),
          MAIL_MODE: "capture",
          PASSWORD_ITERATIONS: "1000",
          R2_ACCOUNT_ID: "test-account",
          R2_ACCESS_KEY_ID: "test-access-key",
          R2_SECRET_ACCESS_KEY: "test-secret-key",
          INSTANCE_ADMIN_EMAILS: " Listed-Admin@Example.com ,second-admin@example.com",
          GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com",
          GOOGLE_CLIENT_SECRET: "test-google-secret",
          GITHUB_OAUTH_CLIENT_ID: "test-github-client",
          GITHUB_OAUTH_CLIENT_SECRET: "test-github-secret",
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    // Each test sets up a whole workspace; under a full parallel run the 5 s default times out at
    // random. A real hang still fails, just later.
    testTimeout: 20_000,
  },
});
