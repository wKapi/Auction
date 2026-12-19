import { prisma } from "./prisma";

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

/** Why a bid was turned down. The UI turns these into sentences. */
export type BidRejection =
  | "NOT_SIGNED_IN"
  | "INVALID_AMOUNT"
  | "NOT_FOUND"
  | "OWN_ITEM"
  | "ENDED"
  | "TOO_LOW";

export type PlaceBidResult =
  | { ok: true; bidId: string; amount: number }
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

    return { ok: true, bidId: bid.id, amount };
  });
}
