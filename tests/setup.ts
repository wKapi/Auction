import { loadTestDatabaseUrl } from "./env";

/**
 * Runs in each test worker before any test module is imported.
 *
 * src/lib/prisma.ts reads DATABASE_URL once, at import time. Overwriting it
 * here — before that module is ever loaded — is what makes the app's own
 * `prisma` client connect to the test branch. Nothing in src/ needs a test
 * mode or an injected client for this to work.
 */
const url = loadTestDatabaseUrl();

process.env.DATABASE_URL = url;

// Both, for the same reason global-setup.ts sets both.
//
// loadTestDatabaseUrl() reads .env.local to compare against, which leaves
// DATABASE_URL_UNPOOLED pointing at the *development* database. src/lib/live.ts
// prefers that variable, so without this line a test that listens for bids
// would open a connection to the developer's real data and then sit there
// waiting for a notification that was sent somewhere else entirely.
process.env.DATABASE_URL_UNPOOLED = url;
