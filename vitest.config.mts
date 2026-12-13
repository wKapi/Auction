import { defineConfig } from "vitest/config";

export default defineConfig({
  // Lets tests import "@/lib/bids" the same way the app does, by reading the
  // paths mapping out of tsconfig.json. Vite resolves these natively now, so
  // this needs no plugin.
  resolve: { tsconfigPaths: true },
  test: {
    // These tests talk to Postgres, not to a DOM. No jsdom, no React.
    environment: "node",
    globalSetup: ["./tests/global-setup.ts"],
    setupFiles: ["./tests/setup.ts"],

    // The concurrency tests depend on two transactions contending for one
    // row. Running test *files* in parallel against a single database would
    // add unrelated contention and make failures hard to read, so files run
    // one at a time. Within a file, tests that need to race do so explicitly
    // with Promise.all.
    fileParallelism: false,

    // A bid that deadlocked would otherwise hang until Vitest's default
    // timeout; a real round trip to Neon is ~100ms, so this is generous.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
