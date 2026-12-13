import { config as loadEnv } from "dotenv";

/**
 * Finds the database the tests are allowed to use, and refuses to hand back
 * anything else.
 *
 * These tests write and delete rows. Pointing them at the development
 * database would quietly destroy real auctions, so the check below is not
 * politeness — it is the only thing standing between `npm test` and your
 * data.
 */
export function loadTestDatabaseUrl(): string {
  loadEnv({ path: ".env.test.local" });
  // Read for comparison only. It is never used to connect.
  loadEnv({ path: ".env.local" });

  const testUrl = process.env.TEST_DATABASE_URL;

  if (!testUrl) {
    throw new Error(
      "TEST_DATABASE_URL is not set. Tests need their own database.\n" +
        "Create one and record it:\n" +
        "  neon branches create --name test\n" +
        '  echo "TEST_DATABASE_URL=\\"$(neon connection-string test)\\"" > .env.test.local',
    );
  }

  // Compare hostnames rather than whole strings: the pooled and unpooled URLs
  // for one branch differ by a "-pooler" suffix and by query parameters, and
  // either would still be the wrong database to truncate.
  const host = new URL(testUrl).hostname.replace("-pooler", "");
  const devUrl = process.env.DATABASE_URL;
  const devHost = devUrl
    ? new URL(devUrl).hostname.replace("-pooler", "")
    : null;

  if (devHost && host === devHost) {
    throw new Error(
      `TEST_DATABASE_URL points at the same database as DATABASE_URL (${host}).\n` +
        "Tests delete rows. Give them a separate Neon branch:\n" +
        "  neon branches create --name test",
    );
  }

  return testUrl;
}
