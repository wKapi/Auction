import { timingSafeEqual } from "node:crypto";
import { closeEndedAuctions } from "@/lib/closing";

/**
 * The scheduled job that closes ended auctions and records their winners.
 *
 * Vercel Cron calls this on the schedule in vercel.json. It sends a GET with
 * `Authorization: Bearer $CRON_SECRET`, taking the value from the project's
 * environment variable of that name.
 *
 * GET Route Handlers are dynamic by default (they have been since Next 15),
 * and this one reads a header besides, so there is no cache to worry about.
 */

/** Compares without leaking, through timing, how much of the secret matched. */
function secretMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  // timingSafeEqual throws on a length mismatch, which would itself be a
  // (small) leak, so length is checked first and the comparison still runs.
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(request: Request) {
  const expected = process.env.CRON_SECRET;

  // Refuse to run rather than run unprotected. An endpoint that mutates rows
  // must never be open just because a variable was forgotten in one
  // environment.
  if (!expected) {
    console.error("close-auctions: CRON_SECRET is not set; refusing to run");
    return Response.json(
      { error: "Cron is not configured" },
      { status: 500 },
    );
  }

  const provided = request.headers.get("authorization") ?? "";

  if (!secretMatches(provided, `Bearer ${expected}`)) {
    // Deliberately says nothing about why.
    return Response.json({ error: "Not authorised" }, { status: 401 });
  }

  const started = Date.now();
  const { closed, alreadyClosed } = await closeEndedAuctions();

  // One line per closed auction in the log: this is the audit trail for a job
  // that nobody watches run.
  for (const auction of closed) {
    console.log(
      `close-auctions: closed ${auction.itemId} (${auction.title}) — ` +
        (auction.winnerId
          ? `won by ${auction.winnerId} at ${auction.finalPrice} tetri`
          : "no bids"),
    );
  }

  return Response.json({
    closed: closed.length,
    withWinner: closed.filter((a) => a.winnerId !== null).length,
    alreadyClosed,
    ms: Date.now() - started,
  });
}
