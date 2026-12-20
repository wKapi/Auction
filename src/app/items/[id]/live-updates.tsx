"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Keeps the item page current while somebody is looking at it.
 *
 * The interesting part is what this component does *not* do: it does not know
 * what a price is, or a bid, and it never puts either on screen. It listens
 * for "something changed" and calls `router.refresh()`.
 *
 * That is deliberate. Refreshing re-runs the server component in
 * src/app/items/[id]/page.tsx and patches the result into the live page, so
 * the price, the bid list, the "current bid" label and anything added later
 * all update from the single piece of rendering code that already exists.
 * The alternative — shipping the new bid in the event and rendering it on the
 * client — means a second implementation of that markup, in a second place,
 * that gets to disagree with the first.
 *
 * It is also the only version that stays correct per-viewer. The refreshed
 * HTML is rendered for whoever is asking, so the seller still sees the
 * seller's page and a signed-out visitor still sees the sign-in prompt.
 *
 * A refresh keeps client state and scroll position, so a half-typed bid
 * amount survives someone else's bid landing.
 */

type Status = "connecting" | "live" | "offline";

/**
 * How long to let a dropped connection look fine before saying so.
 *
 * The stream is deliberately short-lived (see the route handler), so a
 * healthy viewer reconnects about once a minute. Reporting each of those
 * would flicker "Reconnecting…" every minute on a connection that is working
 * perfectly. Only a gap longer than this is worth mentioning.
 */
const OFFLINE_GRACE_MS = 3_000;

/**
 * Bids can arrive in a flurry at the end of an auction. Collapse a burst into
 * one refresh instead of asking the server to re-render once per bid.
 */
const COALESCE_MS = 150;

/**
 * A moment's grace past the deadline before asking the server about it.
 *
 * The server decides whether an auction has ended by comparing `endsAt` to
 * its own clock, so asking at the exact instant invites a refresh that comes
 * back still saying "open" — right, but by a millisecond.
 *
 * Anti-sniping is why this is seconds rather than milliseconds. A bid placed
 * just before the deadline extends the auction, but only once its transaction
 * commits; a refresh landing in that gap would be told the auction ended, and
 * this component unmounts on "ended" — taking the event stream with it. The
 * page would sit there saying "Ended" through two more minutes of bidding.
 *
 * Waiting a few seconds puts the question safely after any bid that was in
 * flight at the deadline, since placing one is a round trip of roughly a
 * hundred milliseconds. The cost of the margin is that an auction with no
 * late bid reads "Ended" a few seconds late, which nobody can act on anyway.
 */
const DEADLINE_BUFFER_MS = 3_000;

/**
 * The floor on that timer, which is what makes a disagreement self-correct.
 *
 * If the refresh comes back and the server still considers the auction open,
 * this component renders again with a new, tiny (or negative) `endsInMs`, and
 * the effect below re-runs. Without a floor that would be a refresh loop; with
 * one it is a slow retry that stops the moment the server agrees — which it
 * must, since its own clock is the thing being waited on.
 */
const MIN_DEADLINE_DELAY_MS = 2_000;

/**
 * setTimeout keeps its delay in a signed 32-bit int. Anything larger
 * overflows and fires *immediately* — which here would mean a refresh, an
 * equally large delay, and another immediate refresh, hammering the server on
 * behalf of any auction more than ~24 days out. Capping it turns that into a
 * harmless re-check in 23 days.
 */
const MAX_TIMEOUT_MS = 2_000_000_000;

export function LiveUpdates({
  itemId,
  endsInMs,
}: {
  itemId: string;
  /** Time left when the server rendered this. See page.tsx for why a duration. */
  endsInMs: number;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<Status>("connecting");

  /**
   * Flips the page to "Ended" when the clock runs out.
   *
   * This is a separate effect from the stream below, and the split matters:
   * `endsInMs` is a fresh number on every render, so sharing one effect would
   * tear down and rebuild the EventSource after every single bid.
   *
   * Nothing is decided here. The timer only prompts a re-read, and the server
   * is still the one that says whether the auction is over — so a viewer
   * cannot talk their own page into closing early.
   */
  useEffect(() => {
    const delay = Math.min(
      MAX_TIMEOUT_MS,
      Math.max(MIN_DEADLINE_DELAY_MS, endsInMs + DEADLINE_BUFFER_MS),
    );

    const timer = setTimeout(() => router.refresh(), delay);
    return () => clearTimeout(timer);
  }, [endsInMs, router]);

  useEffect(() => {
    const source = new EventSource(`/api/items/${itemId}/live`);

    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    let offlineTimer: ReturnType<typeof setTimeout> | null = null;

    const refresh = () => {
      // Already scheduled: this bid will be included in the refresh that is
      // about to run, so there is nothing more to do.
      if (refreshTimer) return;

      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        router.refresh();
      }, COALESCE_MS);
    };

    source.onopen = () => {
      if (offlineTimer) {
        clearTimeout(offlineTimer);
        offlineTimer = null;
      }
      setStatus("live");
    };

    // EventSource retries on its own; this only decides what to say meanwhile.
    source.onerror = () => {
      if (offlineTimer) return;
      offlineTimer = setTimeout(() => {
        offlineTimer = null;
        setStatus("offline");
      }, OFFLINE_GRACE_MS);
    };

    // A new bid landed.
    source.addEventListener("bid", refresh);
    // The server lost its database connection and may have missed a bid, so
    // the page re-reads rather than trusting what it is showing.
    source.addEventListener("resync", refresh);

    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      if (offlineTimer) clearTimeout(offlineTimer);
      // Without this, navigating away leaves the stream open and the server
      // holds a subscription for a viewer that is gone.
      source.close();
    };
  }, [itemId, router]);

  return (
    <span className="mt-1 flex items-center justify-end gap-1.5 text-xs opacity-60">
      <span
        aria-hidden
        className={`h-1.5 w-1.5 rounded-full ${
          status === "live"
            ? "bg-green-600 dark:bg-green-500"
            : status === "offline"
              ? "bg-amber-500"
              : "bg-black/30 dark:bg-white/30"
        }`}
      />
      {status === "live"
        ? "Live"
        : status === "offline"
          ? "Reconnecting…"
          : "Connecting…"}
    </span>
  );
}
