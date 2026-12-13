import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // One Postgres container for the whole run (Testcontainers); each test file or
    // case creates its own database from it, so files can run in parallel.
    globalSetup: ["test/global-setup.ts"],
    setupFiles: ["test/setup-env.ts"],
    // Container start-up on a cold Docker cache.
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
});
