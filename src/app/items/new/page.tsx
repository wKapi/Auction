import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { getSession } from "@/lib/session";
import { ItemForm } from "./item-form";

export const metadata: Metadata = {
  title: "New auction",
};

/**
 * Sends anyone not signed in to /sign-in instead of showing the form.
 *
 * This is for their benefit, not for security — the real check is in the
 * Server Action, which runs whether or not this page was ever rendered.
 */
async function RequireSignIn() {
  const session = await getSession();

  if (!session) {
    redirect("/sign-in");
  }

  return <ItemForm />;
}

export default function NewItemPage() {
  return (
    <main className="mx-auto w-full max-w-xl px-6 py-12">
      <Link href="/items" className="text-sm opacity-70 hover:opacity-100">
        ← All auctions
      </Link>

      <h1 className="mt-4 mb-8 text-2xl font-semibold tracking-tight">
        New auction
      </h1>

      <Suspense fallback={<p className="text-sm opacity-60">Loading…</p>}>
        <RequireSignIn />
      </Suspense>
    </main>
  );
}
