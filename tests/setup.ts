import { loadTestDatabaseUrl } from "./env";

/**
 * Runs in each test worker before any test module is imported.
 *
 * src/lib/prisma.ts reads DATABASE_URL once, at import time. Overwriting it
 * here — before that module is ever loaded — is what makes the app's own
 * `prisma` client connect to the test branch. Nothing in src/ needs a test
 * mode or an injected client for this to work.
 */
process.env.DATABASE_URL = loadTestDatabaseUrl();
