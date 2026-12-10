import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { prisma } from "@/lib/prisma";
import { formatTetri } from "@/lib/money";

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

  // A bad id just returns null; there is no need to validate the shape first.
  const item = await prisma.item.findUnique({
    where: { id },
    include: { seller: { select: { name: true } } },
  });

  // Renders the nearest not-found boundary and sends a 404 status.
  if (!item) {
    notFound();
  }

  const ended = item.endsAt <= new Date();

  return (
    <>
      <div className="flex items-start justify-between gap-6">
        <h1 className="text-2xl font-semibold tracking-tight">{item.title}</h1>
        <span className="shrink-0 pt-1 font-mono">
          {formatTetri(item.startingPrice)}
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

      {item.description ? (
        <p className="mt-6 whitespace-pre-wrap leading-relaxed">
          {item.description}
        </p>
      ) : (
        <p className="mt-6 text-sm italic opacity-50">No description.</p>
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
