import { beforeEach, afterAll, describe, expect, test } from "vitest";
import { prisma } from "@/lib/prisma";
import { placeBid } from "@/lib/bids";
import { createItem, createUser, resetDatabase } from "../../tests/factories";

beforeEach(resetDatabase);
afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

/** Reads back the state that matters after a bid. */
async function readItem(itemId: string) {
  const [item, bids] = await Promise.all([
    prisma.item.findUniqueOrThrow({ where: { id: itemId } }),
    prisma.bid.findMany({
      where: { itemId },
      orderBy: { amount: "asc" },
    }),
  ]);

  return { currentPrice: item.currentPrice, bids };
}

describe("the rules", () => {
  test("a bid above the current price is accepted and becomes the price", async () => {
    const seller = await createUser("Seller");
    const bidder = await createUser("Bidder");
    const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });

    const result = await placeBid({
      itemId: item.id,
      bidderId: bidder.id,
      amount: 1500,
    });

    expect(result).toMatchObject({ ok: true, amount: 1500 });

    const after = await readItem(item.id);
    expect(after.currentPrice).toBe(1500);
    expect(after.bids).toHaveLength(1);
    expect(after.bids[0]).toMatchObject({ amount: 1500, bidderId: bidder.id });
  });

  test("a bid equal to the current price is rejected", async () => {
    const seller = await createUser();
    const bidder = await createUser();
    const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });

    const result = await placeBid({
      itemId: item.id,
      bidderId: bidder.id,
      amount: 1000,
    });

    // "Higher than" is strict, so matching the price is not enough. On a
    // fresh auction that means the first bid has to beat the starting price.
    expect(result).toMatchObject({ ok: false, reason: "TOO_LOW" });
    expect((await readItem(item.id)).bids).toHaveLength(0);
  });

  test("a bid below the current price is rejected, and says what to beat", async () => {
    const seller = await createUser();
    const first = await createUser();
    const second = await createUser();
    const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });

    await placeBid({ itemId: item.id, bidderId: first.id, amount: 2000 });
    const result = await placeBid({
      itemId: item.id,
      bidderId: second.id,
      amount: 1500,
    });

    expect(result).toEqual({
      ok: false,
      reason: "TOO_LOW",
      currentPrice: 2000,
    });

    const after = await readItem(item.id);
    expect(after.currentPrice).toBe(2000);
    expect(after.bids).toHaveLength(1);
  });

  test("the seller cannot bid on their own item", async () => {
    const seller = await createUser();
    const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });

    const result = await placeBid({
      itemId: item.id,
      bidderId: seller.id,
      amount: 5000,
    });

    expect(result).toMatchObject({ ok: false, reason: "OWN_ITEM" });

    const after = await readItem(item.id);
    expect(after.bids).toHaveLength(0);
    // The guarded UPDATE must not have moved the price either.
    expect(after.currentPrice).toBe(1000);
  });

  test("a bid after the auction ends is rejected", async () => {
    const seller = await createUser();
    const bidder = await createUser();
    const item = await createItem({
      sellerId: seller.id,
      startingPrice: 1000,
      endsInMinutes: -1,
    });

    const result = await placeBid({
      itemId: item.id,
      bidderId: bidder.id,
      amount: 9999,
    });

    expect(result).toMatchObject({ ok: false, reason: "ENDED" });
    expect((await readItem(item.id)).bids).toHaveLength(0);
  });

  test("a bid on an item that does not exist is rejected", async () => {
    const bidder = await createUser();

    const result = await placeBid({
      itemId: "no-such-item",
      bidderId: bidder.id,
      amount: 1000,
    });

    expect(result).toMatchObject({ ok: false, reason: "NOT_FOUND" });
  });

  test.each([
    ["zero", 0],
    ["negative", -500],
    ["fractional tetri", 10.5],
    ["NaN", Number.NaN],
    ["beyond a safe integer", Number.MAX_SAFE_INTEGER + 2],
  ])("a %s amount is rejected", async (_label, amount) => {
    const seller = await createUser();
    const bidder = await createUser();
    const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });

    const result = await placeBid({
      itemId: item.id,
      bidderId: bidder.id,
      amount,
    });

    expect(result).toMatchObject({ ok: false, reason: "INVALID_AMOUNT" });
    expect((await readItem(item.id)).bids).toHaveLength(0);
  });
});

/**
 * The reason src/lib/bids.ts is written the way it is.
 *
 * These tests fire real, overlapping transactions at one row. A read-then-write
 * implementation passes every test above and fails these.
 */
describe("two people bidding at the same moment", () => {
  test("only one of two identical bids can win", async () => {
    const seller = await createUser();
    const alice = await createUser("Alice");
    const bob = await createUser("Bob");
    const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });

    // Both bid 1500, at once. Exactly one of them is entitled to it.
    const results = await Promise.all([
      placeBid({ itemId: item.id, bidderId: alice.id, amount: 1500 }),
      placeBid({ itemId: item.id, bidderId: bob.id, amount: 1500 }),
    ]);

    const winners = results.filter((r) => r.ok);
    const losers = results.filter((r) => !r.ok);

    expect(winners).toHaveLength(1);
    expect(losers[0]).toMatchObject({ reason: "TOO_LOW" });

    const after = await readItem(item.id);
    expect(after.bids).toHaveLength(1);
    expect(after.currentPrice).toBe(1500);
  });

  test("ten simultaneous identical bids produce exactly one bid", async () => {
    const seller = await createUser();
    const bidders = await Promise.all(
      Array.from({ length: 10 }, (_, i) => createUser(`Bidder ${i}`)),
    );
    const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });

    const results = await Promise.all(
      bidders.map((bidder) =>
        placeBid({ itemId: item.id, bidderId: bidder.id, amount: 2000 }),
      ),
    );

    expect(results.filter((r) => r.ok)).toHaveLength(1);

    const after = await readItem(item.id);
    expect(after.bids).toHaveLength(1);
    expect(after.currentPrice).toBe(2000);
  });

  test("simultaneous rising bids leave the price equal to the highest accepted bid", async () => {
    const seller = await createUser();
    const bidders = await Promise.all(
      Array.from({ length: 8 }, (_, i) => createUser(`Bidder ${i}`)),
    );
    const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });

    // Eight different amounts, all in flight together and in no particular
    // order of arrival.
    const amounts = [1800, 1100, 2400, 1500, 1200, 2000, 1300, 1600];

    const results = await Promise.all(
      bidders.map((bidder, i) =>
        placeBid({ itemId: item.id, bidderId: bidder.id, amount: amounts[i] }),
      ),
    );

    const accepted = results.flatMap((r) => (r.ok ? [r.amount] : []));

    // How many get through depends on the order the database happens to
    // serialise them in, so the count is not fixed. What must always hold:
    expect(accepted.length).toBeGreaterThan(0);

    const after = await readItem(item.id);

    // 1. The stored price is exactly the highest bid that was accepted —
    //    never a stale lower one that overwrote a higher one.
    expect(after.currentPrice).toBe(Math.max(...accepted));

    // 2. Every accepted bid, and only those, was written.
    expect(after.bids.map((b) => b.amount)).toEqual(
      [...accepted].sort((a, b) => a - b),
    );

    // 3. The highest bid overall always wins, because nothing can beat it.
    expect(after.currentPrice).toBe(Math.max(...amounts));

    // 4. Read in the order they were accepted, the amounts strictly rise.
    const inOrder = await prisma.bid.findMany({
      where: { itemId: item.id },
      orderBy: { createdAt: "asc" },
    });
    for (let i = 1; i < inOrder.length; i++) {
      expect(inOrder[i].amount).toBeGreaterThan(inOrder[i - 1].amount);
    }
  });

  test("a bid racing the closing time cannot land after it", async () => {
    const seller = await createUser();
    const bidder = await createUser();
    // Closes a heartbeat from now, so the bid and the deadline genuinely race.
    const item = await createItem({
      sellerId: seller.id,
      startingPrice: 1000,
      endsInMinutes: 0.0005, // 30ms
    });

    const result = await placeBid({
      itemId: item.id,
      bidderId: bidder.id,
      amount: 2000,
    });

    const after = await readItem(item.id);

    // Either outcome is legitimate — what must never happen is a bid being
    // recorded while the price stays put, or the price moving with no bid
    // behind it. The two agree in both branches.
    if (result.ok) {
      expect(after.bids).toHaveLength(1);
      expect(after.currentPrice).toBe(2000);
    } else {
      expect(result.reason).toBe("ENDED");
      expect(after.bids).toHaveLength(0);
      expect(after.currentPrice).toBe(1000);
    }
  });
});
