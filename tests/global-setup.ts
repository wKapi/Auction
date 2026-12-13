import { execFileSync } from "node:child_process";
import { loadTestDatabaseUrl } from "./env";

/**
 * Runs once, before any test file.
 *
 * Brings the test database's schema up to date, so a newly added migration is
 * never something you have to remember to apply by hand before running tests.
 */
export default function globalSetup() {
  const url = loadTestDatabaseUrl();

  execFileSync("npx", ["prisma", "migrate", "deploy"], {
    stdio: "inherit",
    env: {
      ...process.env,
      // prisma7.config.ts prefers DATABASE_URL_UNPOOLED for DDL. Both are set
      // to the test branch so neither can reach the development database.
      DATABASE_URL: url,
      DATABASE_URL_UNPOOLED: url,
    },
  });
}
