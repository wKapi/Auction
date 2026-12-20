import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@/lib/prisma";
import { placeBid, SNIPE_WINDOW_MS, SNIPE_EXTENSION_MS } from "@/lib/bids";
import { createItem, createUser, resetDatabase } from "../../tests/factories";

beforeEach(resetDatabase);
afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

async function endsAtOf(itemId: string): Promise<Date> {
  const item = await prisma.item.findUniqueOrThrow({
    where: { id: itemId },
    select: { endsAt: true },
  });
  return item.endsAt;
}

/**
 * The extension is measured from the moment the bid lands, which is a moment
 * the test cannot know exactly. So assert it is about right rather than
 * exactly right — a couple of seconds covers a real round trip to Neon.
 */
function expectAboutNowPlus(actual: Date, offsetMs: number) {
  const drift = Math.abs(actual.getTime() - (Date.now() + offsetMs));
  expect(drift).toBeLessThan(5_000);
}

describe("anti-sniping", () => {
  test("a bid inside the window pushes the end back", async () => {
    const seller = await createUser();
    const bidder = await createUser();
    // Half a minute left: comfortably inside a two-minute window.
    const item = await createItem({
      sellerId: seller.id,
      startingPrice: 1000,
      endsInMinutes: 0.5,
    });
    const before = await endsAtOf(item.id);

    const result = await placeBid({
      itemId: item.id,
      bidderId: bidder.id,
      amount: 1500,
    });

    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.extendedTo).toBeInstanceOf(Date);

    const after = await endsAtOf(item.id);
    expect(after.getTime()).toBeGreaterThan(before.getTime());
    expectAboutNowPlus(after, SNIPE_EXTENSION_MS);
  });

  test("a bid outside the window leaves the end alone", async () => {
    const seller = await createUser();
    const bidder = await createUser();
    const item = await createItem({
      sellerId: seller.id,
      startingPrice: 1000,
      endsInMinutes: 60,
    });
    const before = await endsAtOf(item.id);

    const result = await placeBid({
      itemId: item.id,
      bidderId: bidder.id,
      amount: 1500,
    });

    expect(result).toMatchObject({ ok: true, extendedTo: null });
    expect(await endsAtOf(item.id)).toEqual(before);
  });

  test("an extension never shortens an auction", async () => {
    const seller = await createUser();
    const bidder = await createUser();
    // Just inside the window, so the row matches the extension's WHERE and
    // the new end is genuinely computed rather than skipped. If the window
    // and the extension ever drift apart, this is what catches it.
    const item = await createItem({
      sellerId: seller.id,
      startingPrice: 1000,
      endsInMinutes: SNIPE_WINDOW_MS / 60_000 - 0.05,
    });
    const before = await endsAtOf(item.id);

    await placeBid({ itemId: item.id, bidderId: bidder.id, amount: 1500 });

    const after = await endsAtOf(item.id);
    expect(after.getTime()).toBeGreaterThanOrEqual(before.getTime());
  });

  test("a rejected bid does not extend the auction", async () => {
    const seller = await createUser();
    const bidder = await createUser();
    const item = await createItem({
      sellerId: seller.id,
      startingPrice: 1000,
      endsInMinutes: 0.5,
    });
    const before = await endsAtOf(item.id);

    // Losing a bid must not buy you time. The extension sits after the claim
    // in placeBid, so a rejected bid returns before ever reaching it.
    const result = await placeBid({
      itemId: item.id,
      bidderId: bidder.id,
      amount: 500,
    });

    expect(result).toMatchObject({ ok: false, reason: "TOO_LOW" });
    expect(await endsAtOf(item.id)).toEqual(before);
  });

  test("a bid on an auction that already ended does not revive it", async () => {
    const seller = await createUser();
    const bidder = await createUser();
    const item = await createItem({
      sellerId: seller.id,
      startingPrice: 1000,
      endsInMinutes: -1,
    });
    const before = await endsAtOf(item.id);

    // `endsAt <= now` is inside the extension's WHERE too, so without the
    // claim guarding it first this bid would push a finished auction back
    // into life. It is rejected before that can happen.
    const result = await placeBid({
      itemId: item.id,
      bidderId: bidder.id,
      amount: 1500,
    });

    expect(result).toMatchObject({ ok: false, reason: "ENDED" });
    expect(await endsAtOf(item.id)).toEqual(before);
  });

  test("repeated late bids keep extending it", async () => {
    const seller = await createUser();
    const first = await createUser();
    const second = await createUser();
    const item = await createItem({
      sellerId: seller.id,
      startingPrice: 1000,
      endsInMinutes: 0.5,
    });

    // The point of the rule: the auction ends when bidding stops, not when
    // the original clock ran out.
    await placeBid({ itemId: item.id, bidderId: first.id, amount: 1500 });
    const afterFirst = await endsAtOf(item.id);

    await placeBid({ itemId: item.id, bidderId: second.id, amount: 2000 });
    const afterSecond = await endsAtOf(item.id);

    expect(afterSecond.getTime()).toBeGreaterThan(afterFirst.getTime());
    expectAboutNowPlus(afterSecond, SNIPE_EXTENSION_MS);
  });

  test("the loser of a race does not extend the auction either", async () => {
    const seller = await createUser();
    const winner = await createUser();
    const loser = await createUser();
    const item = await createItem({
      sellerId: seller.id,
      startingPrice: 1000,
      endsInMinutes: 0.5,
    });

    // Two late bids at once. Exactly one claims the row, and only that one
    // should reach the extension — so the end moves once, not twice.
    const [a, b] = await Promise.all([
      placeBid({ itemId: item.id, bidderId: winner.id, amount: 1500 }),
      placeBid({ itemId: item.id, bidderId: loser.id, amount: 1500 }),
    ]);

    const outcomes = [a, b];
    expect(outcomes.filter((r) => r.ok)).toHaveLength(1);
    expect(outcomes.filter((r) => !r.ok)).toHaveLength(1);

    const winningBid = outcomes.find((r) => r.ok)!;
    expect(winningBid.ok && winningBid.extendedTo).toBeInstanceOf(Date);
    expectAboutNowPlus(await endsAtOf(item.id), SNIPE_EXTENSION_MS);
  });
});
