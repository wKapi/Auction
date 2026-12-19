import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@/lib/prisma";
import { closeEndedAuctions } from "@/lib/closing";
import { placeBid } from "@/lib/bids";
import { createItem, createUser, resetDatabase } from "../../tests/factories";

beforeEach(async () => {
  await resetDatabase();
  // The test branch is a copy of a real database, so it holds auctions these
  // tests did not create — some of them long past their end time. The job is
  // global by design and would close those too, which would show up in every
  // count below. Draining the backlog once leaves "nothing is due" as the
  // starting state, so a test's numbers are about its own auctions.
  await closeEndedAuctions();
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

const readItem = (id: string) =>
  prisma.item.findUniqueOrThrow({ where: { id } });

describe("closing ended auctions", () => {
  test("records the highest bidder as the winner", async () => {
    const seller = await createUser("Seller");
    const low = await createUser("Low");
    const high = await createUser("High");
    // Still open, so bids are accepted.
    const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });

    await placeBid({ itemId: item.id, bidderId: low.id, amount: 1500 });
    await placeBid({ itemId: item.id, bidderId: high.id, amount: 2500 });

    // Time passes: the auction's end slides into the past.
    await prisma.item.update({
      where: { id: item.id },
      data: { endsAt: new Date(Date.now() - 1000) },
    });

    const result = await closeEndedAuctions();

    expect(result.closed).toHaveLength(1);
    expect(result.closed[0]).toMatchObject({
      itemId: item.id,
      winnerId: high.id,
      finalPrice: 2500,
    });

    const after = await readItem(item.id);
    expect(after.winnerId).toBe(high.id);
    expect(after.closedAt).not.toBeNull();
  });

  test("closes an auction with no bids and leaves the winner empty", async () => {
    const seller = await createUser();
    const item = await createItem({
      sellerId: seller.id,
      startingPrice: 1000,
      endsInMinutes: -5,
    });

    const result = await closeEndedAuctions();

    expect(result.closed).toHaveLength(1);
    expect(result.closed[0]).toMatchObject({
      winnerId: null,
      finalPrice: 1000,
    });

    const after = await readItem(item.id);
    expect(after.closedAt).not.toBeNull();
    expect(after.winnerId).toBeNull();
  });

  test("leaves auctions that are still running alone", async () => {
    const seller = await createUser();
    const open = await createItem({
      sellerId: seller.id,
      endsInMinutes: 60,
    });
    const done = await createItem({
      sellerId: seller.id,
      endsInMinutes: -1,
    });

    const result = await closeEndedAuctions();

    expect(result.closed.map((c) => c.itemId)).toEqual([done.id]);
    expect((await readItem(open.id)).closedAt).toBeNull();
  });

  test("running it again changes nothing", async () => {
    const seller = await createUser();
    const bidder = await createUser();
    const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });
    await placeBid({ itemId: item.id, bidderId: bidder.id, amount: 2000 });
    await prisma.item.update({
      where: { id: item.id },
      data: { endsAt: new Date(Date.now() - 1000) },
    });

    const first = await closeEndedAuctions();
    const afterFirst = await readItem(item.id);

    const second = await closeEndedAuctions();
    const afterSecond = await readItem(item.id);

    expect(first.closed).toHaveLength(1);
    // Nothing is due the second time, so there is nothing to claim or skip.
    expect(second.closed).toHaveLength(0);
    expect(second.alreadyClosed).toBe(0);

    // The record of what was decided, and when, does not move.
    expect(afterSecond.winnerId).toBe(afterFirst.winnerId);
    expect(afterSecond.closedAt?.getTime()).toBe(afterFirst.closedAt?.getTime());
  });

  test("a closed auction takes no further bids", async () => {
    const seller = await createUser();
    const bidder = await createUser();
    const item = await createItem({
      sellerId: seller.id,
      startingPrice: 1000,
      endsInMinutes: -1,
    });

    await closeEndedAuctions();

    const result = await placeBid({
      itemId: item.id,
      bidderId: bidder.id,
      amount: 9999,
    });

    expect(result).toMatchObject({ ok: false, reason: "ENDED" });
    expect(await prisma.bid.count({ where: { itemId: item.id } })).toBe(0);
    expect((await readItem(item.id)).currentPrice).toBe(1000);
  });

  test("closes a backlog of several auctions in one run", async () => {
    const seller = await createUser();
    const bidder = await createUser();
    const items = await Promise.all([
      createItem({ sellerId: seller.id, endsInMinutes: -3 }),
      createItem({ sellerId: seller.id, endsInMinutes: -2 }),
      createItem({ sellerId: seller.id, endsInMinutes: -1 }),
    ]);
    await placeBid({
      itemId: items[1].id,
      bidderId: bidder.id,
      amount: 5000,
    }).catch(() => {});

    const result = await closeEndedAuctions();

    expect(result.closed).toHaveLength(3);
    for (const item of items) {
      expect((await readItem(item.id)).closedAt).not.toBeNull();
    }
  });
});

describe("closing races", () => {
  test("two job runs at once close it exactly once, with one winner", async () => {
    const seller = await createUser();
    const bidder = await createUser();
    const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });
    await placeBid({ itemId: item.id, bidderId: bidder.id, amount: 3000 });
    await prisma.item.update({
      where: { id: item.id },
      data: { endsAt: new Date(Date.now() - 1000) },
    });

    // A retry firing while the first run is still going.
    const [a, b] = await Promise.all([
      closeEndedAuctions(),
      closeEndedAuctions(),
    ]);

    // Exactly one run closed it; the other found it already claimed.
    const closedCount = a.closed.length + b.closed.length;
    expect(closedCount).toBe(1);

    const after = await readItem(item.id);
    expect(after.winnerId).toBe(bidder.id);
    expect(after.closedAt).not.toBeNull();
  });

  test("a bid landing as the job closes is either counted or refused, never lost", async () => {
    // Repeated with the job firing a little later each time, to sweep the
    // window around the auction's expiry rather than probing one instant.
    // The dangerous interleaving — the job reading the bids after a bid has
    // been accepted but before it is visible — is only reachable somewhere in
    // this range, and where exactly depends on the network.
    for (let attempt = 0; attempt < 8; attempt++) {
      const fireJobAfterMs = attempt * 15;
      await resetDatabase();

      const seller = await createUser();
      const bidder = await createUser();
      // Ends in a few milliseconds, so the bid and the job collide.
      const item = await createItem({
        sellerId: seller.id,
        startingPrice: 1000,
        endsInMinutes: 0.0008, // ~50ms
      });

      const [bidResult] = await Promise.all([
        placeBid({ itemId: item.id, bidderId: bidder.id, amount: 4000 }),
        // Fires around when the auction expires, a bit later each attempt.
        new Promise((r) => setTimeout(r, fireJobAfterMs)).then(() =>
          closeEndedAuctions(),
        ),
      ]);

      const after = await readItem(item.id);
      const bids = await prisma.bid.findMany({ where: { itemId: item.id } });

      if (bidResult.ok) {
        // The bid got in before closing, so it must be the recorded winner.
        // The failure this guards against is a winner recorded from a stale
        // read that misses the last bid.
        expect(bids).toHaveLength(1);
        expect(after.currentPrice).toBe(4000);
        if (after.closedAt !== null) {
          expect(after.winnerId).toBe(bidder.id);
        }
      } else {
        // The bid was refused, so it must not have influenced anything.
        expect(bids).toHaveLength(0);
        expect(after.currentPrice).toBe(1000);
        expect(after.winnerId).toBeNull();
      }
    }
  });
});
