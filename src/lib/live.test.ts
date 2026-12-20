import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@/lib/prisma";
import { placeBid } from "@/lib/bids";
import {
  closeLiveConnection,
  subscribeToItem,
  waitUntilListening,
  type LiveEvent,
} from "@/lib/live";
import { createItem, createUser, resetDatabase } from "../../tests/factories";

beforeEach(resetDatabase);
afterAll(async () => {
  await resetDatabase();
  // The hub holds an idle socket, which would keep this worker alive after
  // the last test finished.
  closeLiveConnection();
  await prisma.$disconnect();
});

/**
 * Subscribes, then resolves on the first event for that item.
 *
 * Returns the promise *and* a ready promise, because the order matters: the
 * LISTEN has to be registered with Postgres before the bid is placed, or the
 * notification goes out to nobody and the test fails for the wrong reason.
 */
function watch(itemId: string, timeoutMs = 10_000) {
  let settle!: (event: LiveEvent) => void;
  let fail!: (error: Error) => void;

  const event = new Promise<LiveEvent>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });

  // The deadline is also how the "nothing should arrive" tests pass: they
  // expect this rejection. So `stop` below must not cancel it — unsubscribing
  // is exactly the case where we still want the timer to have the last word.
  const timer = setTimeout(
    () => fail(new Error(`no live event within ${timeoutMs}ms`)),
    timeoutMs,
  );
  timer.unref();

  const unsubscribe = subscribeToItem(itemId, (received) => {
    clearTimeout(timer);
    settle(received);
  });

  return { event, ready: waitUntilListening(), stop: unsubscribe };
}

describe("live bid events", () => {
  test("a placed bid reaches a subscriber", async () => {
    const seller = await createUser("Seller");
    const bidder = await createUser("Bidder");
    const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });

    const watcher = watch(item.id);
    await watcher.ready;

    const result = await placeBid({
      itemId: item.id,
      bidderId: bidder.id,
      amount: 1500,
    });
    expect(result).toMatchObject({ ok: true });

    const event = await watcher.event;
    watcher.stop();

    expect(event).toEqual({
      type: "bid",
      // The new price, so a listener knows what changed without re-reading.
      bid: { itemId: item.id, bidId: expect.any(String), amount: 1500 },
    });
  });

  test("a rejected bid announces nothing", async () => {
    const seller = await createUser();
    const bidder = await createUser();
    const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });

    // The NOTIFY is inside placeBid's transaction, so a bid that loses must
    // not be announced — this is the half of "transactional" that a fetch or
    // an event emitter in that position would get wrong.
    const watcher = watch(item.id, 2_000);
    await watcher.ready;

    const result = await placeBid({
      itemId: item.id,
      bidderId: bidder.id,
      amount: 500, // below the starting price
    });
    expect(result).toMatchObject({ ok: false, reason: "TOO_LOW" });

    await expect(watcher.event).rejects.toThrow("no live event");
    watcher.stop();
  });

  test("a bid on one auction is not delivered to watchers of another", async () => {
    const seller = await createUser();
    const bidder = await createUser();
    const [watched, other] = await Promise.all([
      createItem({ sellerId: seller.id, startingPrice: 1000 }),
      createItem({ sellerId: seller.id, startingPrice: 1000 }),
    ]);

    // One channel carries every auction's bids, so the fan-out in live.ts is
    // the only thing keeping them apart. This is that check.
    const watcher = watch(watched.id, 2_000);
    await watcher.ready;

    await placeBid({ itemId: other.id, bidderId: bidder.id, amount: 1500 });

    await expect(watcher.event).rejects.toThrow("no live event");
    watcher.stop();
  });

  test("every subscriber to an auction is told", async () => {
    const seller = await createUser();
    const bidder = await createUser();
    const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });

    // The point of the hub: many viewers, one database connection.
    const watchers = [watch(item.id), watch(item.id), watch(item.id)];
    await Promise.all(watchers.map((w) => w.ready));

    await placeBid({ itemId: item.id, bidderId: bidder.id, amount: 2000 });

    const events = await Promise.all(watchers.map((w) => w.event));
    for (const w of watchers) w.stop();

    for (const event of events) {
      expect(event).toMatchObject({ type: "bid", bid: { amount: 2000 } });
    }
  });

  test("unsubscribing stops delivery", async () => {
    const seller = await createUser();
    const bidder = await createUser();
    const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });

    // A viewer who closed the tab must stop costing anything. If this leaked,
    // the hub would never close its connection either.
    const gone = watch(item.id, 2_000);
    await gone.ready;
    gone.stop();

    // A second, live watcher proves the notification really was sent — so the
    // first one's silence is the unsubscribe working, not a lost event.
    const present = watch(item.id);
    await present.ready;

    await placeBid({ itemId: item.id, bidderId: bidder.id, amount: 1500 });

    await expect(present.event).resolves.toMatchObject({ type: "bid" });
    await expect(gone.event).rejects.toThrow("no live event");
    present.stop();
  });
});
