import { prisma } from "./prisma";

/**
 * Closing auctions whose time is up.
 *
 * Run on a schedule — see src/app/api/cron/close-auctions/route.ts. Like
 * src/lib/bids.ts this knows nothing about HTTP, so it can be called from the
 * route, from a script, or straight from a test.
 *
 *
 * ## Why closing is a write, not a calculation
 *
 * "Has this auction ended?" can always be answered by comparing endsAt to the
 * clock. "Who won?" could likewise be answered by taking the highest bid. So
 * why store anything?
 *
 * Because a derived answer is recomputed on every read, and a recorded one
 * happened once. Winning an auction is an event: it is the thing an invoice,
 * a notification or a dispute hangs off. Once closedAt is set, the row is a
 * record of what was decided and when — it cannot quietly change later
 * because a bid was back-dated or a tie-break rule was edited.
 *
 *
 * ## The two races
 *
 * 1. **A bid landing as the auction closes.** Settled by the row lock: this
 *    job's first statement updates the Item row, which is the same row
 *    placeBid updates. One of them waits for the other. See closeAuction.
 *
 * 2. **Two job runs overlapping** — a retry, a manual trigger, a slow run
 *    still going when the next one starts. Settled by the `closedAt: null`
 *    guard, which makes closing idempotent: the second run claims nothing
 *    and reports zero.
 */

export type ClosedAuction = {
  itemId: string;
  title: string;
  /** null when the auction ended with no bids at all. */
  winnerId: string | null;
  /** The winning bid, or the starting price when there was no winner. */
  finalPrice: number;
};

export type CloseResult = {
  closed: ClosedAuction[];
  /** How many were due but not claimed, because another run got there first. */
  alreadyClosed: number;
};

/**
 * Closes one auction, if it is due and not already closed.
 *
 * Returns null when there was nothing to do — which is the normal outcome for
 * a second, overlapping run, not an error.
 */
async function closeAuction(
  itemId: string,
  now: Date,
): Promise<ClosedAuction | null> {
  return prisma.$transaction(async (tx) => {
    // Claim it. The `closedAt: null` guard is what makes this safe to run
    // twice at once: only one transaction can move the row from open to
    // closed, exactly as only one bid can raise the price in placeBid.
    //
    // This also takes the row lock, and holds it until this transaction
    // commits. That is the whole defence against race 1: a bid arriving now
    // blocks here, and once we commit its own guard (endsAt > now) fails.
    // A bid that got in just before us committed first, so the read below
    // sees it.
    const claimed = await tx.item.updateMany({
      where: { id: itemId, closedAt: null, endsAt: { lte: now } },
      data: { closedAt: now },
    });

    if (claimed.count === 0) return null;

    // Safe to read only because we hold the lock: no further bid can be added
    // to this item between here and commit.
    const top = await tx.bid.findFirst({
      where: { itemId },
      // The compare-and-set in placeBid means two bids on one item can never
      // share an amount, so the highest is unique. createdAt is a tie-break
      // that should never be needed — it is here so the rule is written down
      // rather than assumed.
      orderBy: [{ amount: "desc" }, { createdAt: "asc" }],
      select: { bidderId: true, amount: true },
    });

    const item = await tx.item.update({
      where: { id: itemId },
      data: { winnerId: top?.bidderId ?? null },
      select: { title: true, currentPrice: true },
    });

    return {
      itemId,
      title: item.title,
      winnerId: top?.bidderId ?? null,
      // With no bids currentPrice is still the starting price, which is the
      // honest "final price" for an auction nobody wanted.
      finalPrice: item.currentPrice,
    };
  });
}

/**
 * Finds every auction past its end time that has not been closed yet, and
 * closes it.
 *
 * `limit` caps one run so a long backlog cannot run past the platform's
 * request timeout. Whatever is left is picked up next time — the job is
 * designed to be run often and do nothing most of the time.
 */
export async function closeEndedAuctions({
  now = new Date(),
  limit = 100,
}: { now?: Date; limit?: number } = {}): Promise<CloseResult> {
  // Listed first, then claimed one at a time. The list can go stale between
  // the two steps, which is fine: closeAuction re-checks both conditions
  // inside its own transaction, so a stale id simply returns null.
  const due = await prisma.item.findMany({
    where: { closedAt: null, endsAt: { lte: now } },
    orderBy: { endsAt: "asc" },
    take: limit,
    select: { id: true },
  });

  const closed: ClosedAuction[] = [];
  let alreadyClosed = 0;

  // Sequential on purpose. These are independent rows so they could run in
  // parallel, but a backlog is rare and a tidy, predictable job is worth more
  // here than a fast one.
  for (const { id } of due) {
    const result = await closeAuction(id, now);
    if (result) closed.push(result);
    else alreadyClosed++;
  }

  return { closed, alreadyClosed };
}
