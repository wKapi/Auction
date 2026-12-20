"use server";

import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { prisma } from "@/lib/prisma";
import { gelToTetri, formatTetri } from "@/lib/money";
import { getSession } from "@/lib/session";
import { placeBid, type BidRejection } from "@/lib/bids";

export type CreateItemState = { error: string | null };

/**
 * Server Action: runs on the server only, so it can talk to the database
 * directly without a separate API route.
 *
 * Returns an error string instead of throwing, so the form can show the
 * problem next to the fields and keep what the user typed.
 */
export async function createItem(
  _previous: CreateItemState,
  formData: FormData,
): Promise<CreateItemState> {
  // Checked here, not just on the page. A Server Action is reachable by a
  // direct POST, so hiding the form is not a protection.
  const session = await getSession();
  if (!session) {
    return { error: "You need to be signed in to create an auction." };
  }

  const title = String(formData.get("title") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim();
  const priceInput = String(formData.get("startingPrice") ?? "").trim();
  const endsAtInput = String(formData.get("endsAt") ?? "").trim();

  // The browser's `required` and `min` attributes are a convenience, not a
  // guarantee — anyone can POST straight past them. These checks are the ones
  // that actually hold.
  if (!title) {
    return { error: "Title is required." };
  }

  let startingPrice: number;
  try {
    startingPrice = gelToTetri(priceInput);
  } catch {
    return { error: "Starting price must be a positive amount in GEL." };
  }

  const endsAt = new Date(endsAtInput);
  if (Number.isNaN(endsAt.getTime())) {
    return { error: "End time is not a valid date." };
  }
  if (endsAt <= new Date()) {
    return { error: "End time must be in the future." };
  }

  await prisma.item.create({
    data: {
      title,
      description,
      startingPrice,
      endsAt,
      // The seller comes from the session, never from the form — otherwise
      // anyone could post an auction under someone else's name.
      sellerId: session.user.id,
      // A fresh auction's price to beat is its starting price.
      currentPrice: startingPrice,
    },
  });

  // redirect() works by throwing, so it must sit outside any try/catch that
  // would swallow it.
  redirect("/items");
}

export type BidState = {
  error: string | null;
  /** Set after a bid lands, so the form can confirm it. */
  success: string | null;
};

/** Turns a rejection from the data layer into something a person can read. */
function bidErrorMessage(
  reason: BidRejection,
  currentPrice: number | undefined,
): string {
  switch (reason) {
    case "NOT_SIGNED_IN":
      return "You need to be signed in to bid.";
    case "INVALID_AMOUNT":
      return "Enter a bid amount in GEL, for example 25.50.";
    case "NOT_FOUND":
      return "That auction no longer exists.";
    case "OWN_ITEM":
      return "You can't bid on your own auction.";
    case "ENDED":
      return "This auction has ended.";
    case "TOO_LOW":
      // Says the number to beat, which after a lost race is the price the
      // other bidder just set — not the one the page was showing.
      return currentPrice === undefined
        ? "Your bid must be higher than the current price."
        : `Your bid must be higher than ${formatTetri(currentPrice)}.`;
  }
}

/**
 * Server Action behind the bid form.
 *
 * Its job is only the HTTP-shaped part: who is signed in, what the form said,
 * and what the page should do afterwards. The rules themselves live in
 * src/lib/bids.ts.
 */
export async function submitBid(
  _previous: BidState,
  formData: FormData,
): Promise<BidState> {
  // A Server Action is reachable by a direct POST, so this is the check that
  // actually enforces "you must be logged in" — hiding the form does not.
  const session = await getSession();
  if (!session) {
    return { error: bidErrorMessage("NOT_SIGNED_IN", undefined), success: null };
  }

  // The item comes from a hidden field, but it is never trusted: placeBid
  // looks it up and applies every rule against the row it finds.
  const itemId = String(formData.get("itemId") ?? "");
  const amountInput = String(formData.get("amount") ?? "").trim();

  let amount: number;
  try {
    amount = gelToTetri(amountInput);
  } catch {
    return { error: bidErrorMessage("INVALID_AMOUNT", undefined), success: null };
  }

  const result = await placeBid({
    itemId,
    // From the session, so a crafted form cannot bid as somebody else.
    bidderId: session.user.id,
    amount,
  });

  if (!result.ok) {
    return {
      error: bidErrorMessage(result.reason, result.currentPrice),
      success: null,
    };
  }

  // The item page reads the database on every request rather than from a
  // cache, so there are no tags to invalidate — the page just has to re-run.
  // refresh() does exactly that, and unlike redirect() it keeps the state
  // this function returns, so the form can show its confirmation.
  refresh();

  let success = `Your bid of ${formatTetri(result.amount)} is the highest.`;

  // Say so when the bid moved the finish line. The end time on the page will
  // have changed by itself, and a time that changes without explanation
  // looks like a bug — this is the sentence that makes it a rule instead.
  if (result.extendedTo) {
    const endsAt = result.extendedTo.toLocaleString("en-GB", {
      timeStyle: "short",
      timeZone: "Asia/Tbilisi",
    });
    success += ` It was a late bid, so the auction was extended and now ends at ${endsAt}.`;
  }

  return { error: null, success };
}
