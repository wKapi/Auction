import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  createItem,
  createUser,
  resetDatabase,
} from "../../../tests/factories";

/**
 * Tests for the Server Action layer: the signed-in check, reading the form,
 * and where the bidder's identity comes from. The rules themselves are
 * covered against the database in src/lib/bids.test.ts.
 *
 * Two bits of Next.js only work inside a real request, so they are replaced
 * here. Everything below them — including the database — is the real thing.
 */

// getSession() reads request cookies via next/headers. The tests set who is
// signed in by assigning to `currentUserId`.
let currentUserId: string | null = null;
vi.mock("@/lib/session", () => ({
  getSession: async () =>
    currentUserId ? { user: { id: currentUserId } } : null,
}));

// refresh() throws outside a Server Action; the test only needs to know it
// was called.
const refresh = vi.fn();
vi.mock("next/cache", () => ({ refresh: () => refresh() }));

// Imported after the mocks are registered, so the action picks them up.
const { submitBid } = await import("./actions");

const initial = { error: null, success: null };

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
}

beforeEach(async () => {
  currentUserId = null;
  refresh.mockClear();
  await resetDatabase();
});

afterAll(async () => {
  await resetDatabase();
  await prisma.$disconnect();
});

test("a signed-out visitor cannot bid, even by posting straight to the action", async () => {
  const seller = await createUser();
  const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });

  // No session: this is the direct-POST case the form's absence cannot stop.
  const state = await submitBid(initial, form({ itemId: item.id, amount: "20" }));

  expect(state.error).toMatch(/signed in/i);
  expect(await prisma.bid.count({ where: { itemId: item.id } })).toBe(0);
});

test("a signed-in visitor's bid is accepted and the page is refreshed", async () => {
  const seller = await createUser();
  const bidder = await createUser();
  const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });
  currentUserId = bidder.id;

  const state = await submitBid(initial, form({ itemId: item.id, amount: "25.50" }));

  expect(state.error).toBeNull();
  expect(state.success).toContain("25.50");
  expect(refresh).toHaveBeenCalledOnce();

  const bid = await prisma.bid.findFirstOrThrow({ where: { itemId: item.id } });
  // "25.50" GEL became 2550 tetri — no floating point reached the database.
  expect(bid.amount).toBe(2550);
  expect(bid.bidderId).toBe(bidder.id);
});

test("the bidder comes from the session, not from the form", async () => {
  const seller = await createUser();
  const bidder = await createUser();
  const victim = await createUser();
  const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });
  currentUserId = bidder.id;

  // A crafted POST naming somebody else as the bidder.
  await submitBid(
    initial,
    form({ itemId: item.id, amount: "20", bidderId: victim.id }),
  );

  const bid = await prisma.bid.findFirstOrThrow({ where: { itemId: item.id } });
  expect(bid.bidderId).toBe(bidder.id);
});

test("a rejected bid is reported and nothing is refreshed", async () => {
  const seller = await createUser();
  const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });
  currentUserId = seller.id;

  const state = await submitBid(initial, form({ itemId: item.id, amount: "50" }));

  expect(state.error).toMatch(/your own auction/i);
  expect(state.success).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
});

test.each([
  ["empty", ""],
  ["not a number", "abc"],
  ["negative", "-5"],
  ["zero", "0"],
])("an amount that is %s is refused before reaching the database", async (_l, amount) => {
  const seller = await createUser();
  const bidder = await createUser();
  const item = await createItem({ sellerId: seller.id, startingPrice: 1000 });
  currentUserId = bidder.id;

  const state = await submitBid(initial, form({ itemId: item.id, amount }));

  expect(state.error).toMatch(/bid amount/i);
  expect(await prisma.bid.count({ where: { itemId: item.id } })).toBe(0);
});

test("a bid naming an item that does not exist is rejected", async () => {
  const bidder = await createUser();
  currentUserId = bidder.id;

  const state = await submitBid(initial, form({ itemId: "nope", amount: "20" }));

  expect(state.error).toMatch(/no longer exists/i);
});
