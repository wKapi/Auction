import Link from "next/link";
import type { Metadata } from "next";
import { ItemForm } from "./item-form";

export const metadata: Metadata = {
  title: "New auction",
};

export default function NewItemPage() {
  return (
    <main className="mx-auto w-full max-w-xl px-6 py-12">
      <Link href="/items" className="text-sm opacity-70 hover:opacity-100">
        ← All auctions
      </Link>

      <h1 className="mt-4 mb-8 text-2xl font-semibold tracking-tight">
        New auction
      </h1>

      <ItemForm />
    </main>
  );
}
