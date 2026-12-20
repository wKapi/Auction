import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { prisma } from "@/lib/prisma";
import { formatTetri } from "@/lib/money";
import { getSession } from "@/lib/session";
import { SNIPE_WINDOW_MS, SNIPE_EXTENSION_MS } from "@/lib/bids";
import { BidForm } from "./bid-form";
import { LiveUpdates } from "./live-updates";

export const metadata: Metadata = {
  title: "Auction",
};

/**
 * `[id]` in the folder name captures that URL segment, so this file serves
 * /items/<anything>. The captured value arrives as the `params` prop.
 *
 * Two things to note:
 *
 * - `params` is a Promise. It isn't known until a request comes in, so it is
 *   awaited rather than read directly.
 * - There is no `generateStaticParams` here on purpose. Without it the route
 *   renders on every request, which is what live auction data wants. If it
 *   were added it would have to return at least one real param — returning an
 *   empty array is an error under Cache Components.
 */
async function ItemDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  // Both reads are runtime data, and neither needs the other's answer, so
  // they go out together instead of one after the next.
  const [item, session] = await Promise.all([
    // A bad id just returns null; there is no need to validate the shape first.
    prisma.item.findUnique({
      where: { id },
      include: {
        seller: { select: { id: true, name: true } },
        winner: { select: { id: true, name: true } },
        // Newest bids first — the @@index([itemId, createdAt]) on Bid serves
        // exactly this.
        bids: {
          orderBy: { createdAt: "desc" },
          take: 10,
          include: { bidder: { select: { id: true, name: true } } },
        },
      },
    }),
    getSession(),
  ]);

  // Renders the nearest not-found boundary and sends a 404 status.
  if (!item) {
    notFound();
  }

  const now = new Date();
  const ended = item.endsAt <= now;

  // How long this auction has left, measured here on the server.
  //
  // A *duration* rather than the timestamp, on purpose. The browser knows
  // when it received this, so it can count down from it without ever
  // comparing its own clock to the server's — and a viewer whose clock is
  // minutes out still sees the auction end at the right moment. The only
  // error left is how long this response took to arrive, which can make the
  // flip a touch late and never early.
  const endsInMs = item.endsAt.getTime() - now.getTime();
  const viewerId = session?.user.id ?? null;
  const isSeller = viewerId === item.seller.id;

  // Whether to show the form at all. Every one of these conditions is
  // re-checked server-side in placeBid — this only decides what is worth
  // putting on screen.
  const canBid = !ended && viewerId !== null && !isSeller;

  // Who won.
  //
  // Normally this is item.winner, recorded by the closing job. But between an
  // auction ending and the job's next run there is a gap, and during it the
  // page would otherwise have to say nothing — so fall back to the highest
  // bid, which is exactly what the job will record.
  //
  // The two can't disagree: both take the top bid, and no bid can be added
  // after endsAt. The fallback only ever says early what the job makes
  // permanent.
  // bids is ordered newest-first, and the newest is always the highest:
  // placeBid only accepts a bid that beats the current price, so amounts
  // strictly increase. That is the same invariant the job relies on.
  const topBidder = item.bids.at(0)?.bidder ?? null;
  const winner = item.winner ?? (ended ? topBidder : null);

  return (
    <>
      <div className="flex items-start justify-between gap-6">
        <h1 className="text-2xl font-semibold tracking-tight">{item.title}</h1>
        <span className="shrink-0 pt-1 text-right">
          <span className="block font-mono">
            {formatTetri(item.currentPrice)}
          </span>
          <span className="block text-xs opacity-60">
            {item.bids.length > 0 ? "current bid" : "starting price"}
          </span>
          {/*
            Only while the auction is open. A finished auction has nothing
            left to announce, so there is no reason to hold a stream open for
            it — and the indicator would be claiming a liveness that no longer
            means anything.
          */}
          {!ended && <LiveUpdates itemId={item.id} endsInMs={endsInMs} />}
        </span>
      </div>

      <p className="mt-2 text-sm opacity-60">
        Sold by {item.seller.name} ·{" "}
        {ended ? "Ended " : "Ends "}
        <time dateTime={item.endsAt.toISOString()}>
          {item.endsAt.toLocaleString("en-GB", {
            dateStyle: "full",
            timeStyle: "short",
            timeZone: "Asia/Tbilisi",
          })}
        </time>
      </p>

      {/*
        State the rule while it can still apply. An end time that moves on its
        own is alarming; an end time that moves after you were told it would
        is the auction working. Derived from the constants, so the sentence
        cannot drift from the behaviour.
      */}
      {!ended && (
        <p className="mt-1 text-xs opacity-50">
          Bids in the last {SNIPE_WINDOW_MS / 60_000} minutes extend the
          auction by {SNIPE_EXTENSION_MS / 60_000} minutes.
        </p>
      )}

      {ended && (
        <p className="mt-4 rounded-md border border-black/10 dark:border-white/15 px-3 py-2 text-sm">
          {winner ? (
            <>
              <span className="font-medium">
                Ended, won by {winner.name}
              </span>{" "}
              <span className="opacity-60">
                for {formatTetri(item.currentPrice)}
              </span>
              {winner.id === viewerId && (
                <span className="ml-1 font-medium">
                  &mdash; that&apos;s you.
                </span>
              )}
            </>
          ) : (
            <span className="font-medium">Ended with no bids.</span>
          )}
        </p>
      )}

      {item.description ? (
        <p className="mt-6 whitespace-pre-wrap leading-relaxed">
          {item.description}
        </p>
      ) : (
        <p className="mt-6 text-sm italic opacity-50">No description.</p>
      )}

      {canBid ? (
        <BidForm itemId={item.id} currentPrice={item.currentPrice} />
      ) : (
        <p className="mt-8 rounded-md border border-black/10 dark:border-white/15 px-3 py-2 text-sm opacity-70">
          {ended
            ? "This auction has ended."
            : isSeller
              ? "This is your auction, so you can't bid on it."
              : null}
          {!ended && viewerId === null && (
            <>
              <Link href="/sign-in" className="underline">
                Sign in
              </Link>{" "}
              to place a bid.
            </>
          )}
        </p>
      )}

      <h2 className="mt-10 text-sm font-medium">Bids</h2>
      {item.bids.length === 0 ? (
        <p className="mt-2 text-sm opacity-60">No bids yet.</p>
      ) : (
        <ul className="mt-2 flex flex-col divide-y divide-black/10 dark:divide-white/15">
          {item.bids.map((bid) => (
            <li
              key={bid.id}
              className="flex items-baseline justify-between gap-4 py-2 text-sm"
            >
              <span>{bid.bidder.name}</span>
              <span className="flex items-baseline gap-3">
                <time
                  dateTime={bid.createdAt.toISOString()}
                  className="text-xs opacity-50"
                >
                  {bid.createdAt.toLocaleString("en-GB", {
                    dateStyle: "medium",
                    timeStyle: "short",
                    timeZone: "Asia/Tbilisi",
                  })}
                </time>
                <span className="font-mono">{formatTetri(bid.amount)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ItemDetailSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-hidden>
      <div className="h-8 w-2/3 animate-pulse rounded bg-black/5 dark:bg-white/5" />
      <div className="h-4 w-1/3 animate-pulse rounded bg-black/5 dark:bg-white/5" />
      <div className="mt-4 h-20 animate-pulse rounded bg-black/5 dark:bg-white/5" />
    </div>
  );
}

export default function ItemPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12">
      <Link href="/items" className="text-sm opacity-70 hover:opacity-100">
        ← All auctions
      </Link>

      {/*
        The params Promise is passed down without being awaited here. Awaiting
        it in the page body would make the whole route block; inside the
        boundary this shell still prerenders and the detail streams in.
      */}
      <div className="mt-6">
        <Suspense fallback={<ItemDetailSkeleton />}>
          <ItemDetail params={params} />
        </Suspense>
      </div>
    </main>
  );
}
