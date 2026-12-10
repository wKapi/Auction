import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { prisma } from "@/lib/prisma";
import { formatTetri } from "@/lib/money";

export const metadata: Metadata = {
  title: "Auctions",
};

/**
 * Reads the database on every request, so a newly created item always shows up.
 *
 * Cache Components is enabled in next.config.ts, which means uncached data like
 * this has to sit inside a <Suspense> boundary: the page shell prerenders and
 * this part streams in at runtime.
 */
async function ItemList() {
  const items = await prisma.item.findMany({
    orderBy: { endsAt: "asc" },
    // Pulls the seller's name in the same query instead of one query per row.
    include: { seller: { select: { name: true } } },
  });

  if (items.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-black/15 dark:border-white/20 px-6 py-12 text-center text-sm opacity-70">
        No auctions yet.{" "}
        <Link href="/items/new" className="underline">
          Create the first one
        </Link>
        .
      </p>
    );
  }

  const now = new Date();

  return (
    <ul className="flex flex-col gap-3">
      {items.map((item) => {
        const ended = item.endsAt <= now;

        return (
          <li
            key={item.id}
            className="rounded-lg border border-black/10 dark:border-white/15 p-4"
          >
            <div className="flex items-baseline justify-between gap-4">
              <h2 className="font-medium">
                <Link href={`/items/${item.id}`} className="hover:underline">
                  {item.title}
                </Link>
              </h2>
              <span className="shrink-0 font-mono text-sm">
                {formatTetri(item.startingPrice)}
              </span>
            </div>

            {item.description && (
              <p className="mt-1.5 text-sm opacity-70">{item.description}</p>
            )}

            <p className="mt-3 text-xs opacity-60">
              by {item.seller.name} ·{" "}
              {ended ? "Ended " : "Ends "}
              <time dateTime={item.endsAt.toISOString()}>
                {item.endsAt.toLocaleString("en-GB", {
                  dateStyle: "medium",
                  timeStyle: "short",
                  timeZone: "Asia/Tbilisi",
                })}
              </time>
            </p>
          </li>
        );
      })}
    </ul>
  );
}

function ItemListSkeleton() {
  return (
    <ul className="flex flex-col gap-3" aria-hidden>
      {[0, 1, 2].map((i) => (
        <li
          key={i}
          className="h-24 animate-pulse rounded-lg border border-black/10 dark:border-white/15 bg-black/5 dark:bg-white/5"
        />
      ))}
    </ul>
  );
}

export default function ItemsPage() {
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12">
      <div className="mb-8 flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Auctions</h1>
        <Link
          href="/items/new"
          className="rounded-md bg-foreground text-background px-4 py-2 text-sm font-medium"
        >
          New auction
        </Link>
      </div>

      <Suspense fallback={<ItemListSkeleton />}>
        <ItemList />
      </Suspense>
    </main>
  );
}
