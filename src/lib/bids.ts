import { prisma } from "./prisma";
import { BID_CHANNEL, type BidEvent } from "./live";

/**
 * Placing a bid.
 *
 * This file deliberately knows nothing about HTTP, sessions or forms — it
 * takes a bidder id and returns a result object. That is what makes the rules
 * testable without a browser, and it is what the tests in
 * src/lib/bids.test.ts drive directly.
 *
 *
 * ## Why this is not a read-then-write
 *
 * The obvious shape is: read the item, check the price in JavaScript, then
 * write the bid.
 *
 *     const item = await prisma.item.findUnique(...)   // currentPrice = 10
 *     if (amount > item.currentPrice) {                // ← two requests both
 *       await prisma.bid.create(...)                   //   pass this check
 *     }
 *
 * That is a lost update. Two people bidding 11 ₾ at the same moment both read
 * 10, both decide they are winning, and both write. The auction ends with two
 * "winning" bids at the same price, or with the lower one recorded last.
 *
 * The gap is between the read and the write, so the fix is to remove the gap:
 * do the check *inside* the write, as a WHERE clause, and let Postgres settle
 * it. See placeBid below.
 */

/**
 * ## Anti-sniping
 *
 * Without a rule, the winning move in a timed auction is to bid once, as late
 * as possible. Nobody can respond, so the price settles below what someone
 * was willing to pay and the earlier bidders never got the auction they were
 * promised. Sniping is not cheating — it is the rational play, which is why
 * it has to be designed out rather than discouraged.
 *
 * So a bid inside the last SNIPE_WINDOW_MS moves the end to
 * SNIPE_EXTENSION_MS from now. The auction stops when bidding stops, not when
 * the clock happens to run out, and the last bid is always one somebody had a
 * chance to answer.
 */

/** A bid landing this close to the end extends the auction. */
export const SNIPE_WINDOW_MS = 2 * 60_000;

/**
 * How long after a late bid the auction then ends.
 *
 * Keep this >= SNIPE_WINDOW_MS. The extension is written as a plain "set
 * endsAt to this", so a shorter extension than the window would let a bid
 * near the far edge of the window pull the end *closer* — cutting an auction
 * short, which is the opposite of the point. Equal values, as here, make that
 * impossible.
 */
export const SNIPE_EXTENSION_MS = 2 * 60_000;

/** Why a bid was turned down. The UI turns these into sentences. */
export type BidRejection =
  | "NOT_SIGNED_IN"
  | "INVALID_AMOUNT"
  | "NOT_FOUND"
  | "OWN_ITEM"
  | "ENDED"
  | "TOO_LOW";

export type PlaceBidResult =
  | {
      ok: true;
      bidId: string;
      amount: number;
      /** The auction's new end time if this bid extended it, else null. */
      extendedTo: Date | null;
    }
  /** `currentPrice` is present on TOO_LOW so the form can say what to beat. */
  | { ok: false; reason: BidRejection; currentPrice?: number };

export type PlaceBidInput = {
  itemId: string;
  /** From the session. Never from user input. */
  bidderId: string;
  /** Whole tetri, like every other amount in this app. */
  amount: number;
};

export async function placeBid({
  itemId,
  bidderId,
  amount,
}: PlaceBidInput): Promise<PlaceBidResult> {
  // Guard the shape of the amount before touching the database. Money is
  // whole tetri, so anything fractional, negative, NaN or past 2^53 is a bug
  // or an attack, not a bid.
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    return { ok: false, reason: "INVALID_AMOUNT" };
  }

  return prisma.$transaction(async (tx) => {
    const now = new Date();

    // The whole safety story is in this one statement.
    //
    // Every rule that depends on database state — the auction is still open,
    // you are not the seller, your bid beats the current price — is a
    // condition in the WHERE clause. Postgres evaluates them while holding
    // the row lock on that Item, so no other transaction can change the
    // answer between the check and the write.
    //
    // When two bids arrive together:
    //
    //   1. Both statements target the same Item row.
    //   2. The first one locks it, raises currentPrice to its amount, commits.
    //   3. The second has been *blocked* on that lock all along. When it is
    //      released, READ COMMITTED makes Postgres re-read the row and
    //      re-evaluate the WHERE against the new, committed currentPrice.
    //   4. The loser's condition is now false, so it updates 0 rows.
    //
    // Step 3 is the part worth remembering: Postgres does not quietly apply
    // the update to a stale row. `count` is the verdict, and it is honest.
    //
    // updateMany, not update, on purpose: `update` throws when it matches
    // nothing, and losing a race is an expected outcome here, not an error.
    const claimed = await tx.item.updateMany({
      where: {
        id: itemId,
        // "You can't bid after the auction ends." Checked against the
        // database row inside the lock, so a bid cannot slip in alongside the
        // deadline.
        endsAt: { gt: now },
        // And never on an auction the closing job has already settled. This
        // is belt and braces — a closed auction has necessarily passed its
        // endsAt — but it means a bid can never land after a winner was
        // recorded, whatever the server's clock thinks the time is.
        closedAt: null,
        // "You can't bid on your own item."
        sellerId: { not: bidderId },
        // "A bid must be higher than the current price."
        currentPrice: { lt: amount },
      },
      data: { currentPrice: amount },
    });

    if (claimed.count === 0) {
      // The bid lost. Nothing has been written, and the transaction will
      // commit an empty change set.
      //
      // Now — and only now — read the item to explain *why*. This read cannot
      // reintroduce the race: the decision was already made above, and this
      // only picks the wording. Under READ COMMITTED it sees whatever the
      // winner committed, which is exactly the price the user has to beat.
      const item = await tx.item.findUnique({
        where: { id: itemId },
        select: {
          sellerId: true,
          endsAt: true,
          closedAt: true,
          currentPrice: true,
        },
      });

      if (!item) return { ok: false, reason: "NOT_FOUND" };
      if (item.sellerId === bidderId) return { ok: false, reason: "OWN_ITEM" };
      if (item.closedAt !== null || item.endsAt <= now) {
        return { ok: false, reason: "ENDED" };
      }

      return { ok: false, reason: "TOO_LOW", currentPrice: item.currentPrice };
    }

    // The bid won the row. Record it in the same transaction, so the Bid row
    // and the raised currentPrice become visible together — there is no
    // instant where the price has moved but the bid explaining it is missing.
    const bid = await tx.bid.create({
      data: { itemId, bidderId, amount },
      select: { id: true },
    });

    // Anti-sniping: a bid in the dying moments buys everyone else more time.
    //
    // This reads as one statement with no branch, and that is the trick. The
    // WHERE asks "does this auction end within the window?" — if it does, the
    // end moves; if the bid came early, nothing matches and nothing changes.
    // There is no need to read endsAt first and decide in JavaScript, so
    // there is no read-then-write gap to get wrong.
    //
    // It also cannot shorten an auction. `endsAt <= windowEnds` is the only
    // row it will touch, and windowEnds equals extendedTo, so the new value
    // is never earlier than the old one. That is the invariant the comment on
    // SNIPE_EXTENSION_MS is protecting.
    //
    // Safe to run as a separate statement because the updateMany above took
    // the lock on this Item row and holds it until commit — no other bid can
    // interleave between the two.
    const windowEnds = new Date(now.getTime() + SNIPE_WINDOW_MS);
    const extendedTo = new Date(now.getTime() + SNIPE_EXTENSION_MS);

    const extension = await tx.item.updateMany({
      where: { id: itemId, endsAt: { lte: windowEnds } },
      data: { endsAt: extendedTo },
    });

    const extended = extension.count > 0;

    // Tell anyone watching this auction that the price moved. See
    // src/lib/live.ts for who is listening and why it is the database that
    // does the telling.
    //
    // Two properties of NOTIFY make this the right place for it:
    //
    // - It is transactional. Postgres holds the notification until COMMIT and
    //   drops it on ROLLBACK, so a listener can never be told about a bid
    //   that did not happen, nor see the news before the rows it describes.
    //   A `fetch` or an event emitter here would have neither guarantee.
    // - It is per-database, not per-connection. This statement goes out over
    //   the pooled connection, and the direct connection in live.ts still
    //   receives it — on any server instance, not just this one.
    //
    // It is also the last thing the transaction does, so a failure here would
    // roll the bid back. pg_notify's only real failure is an oversized
    // payload (8 KB), which these three short fields cannot reach.
    const event: BidEvent = { itemId, bidId: bid.id, amount };
    await tx.$executeRaw`SELECT pg_notify(${BID_CHANNEL}, ${JSON.stringify(event)})`;

    return {
      ok: true,
      bidId: bid.id,
      amount,
      extendedTo: extended ? extendedTo : null,
    };
  });
}
