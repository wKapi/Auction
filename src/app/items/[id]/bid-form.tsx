"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { submitBid, type BidState } from "../actions";
import { formatTetri } from "@/lib/money";

const initialState: BidState = { error: null, success: null };

function SubmitButton() {
  const { pending } = useFormStatus();

  return (
    <button
      type="submit"
      disabled={pending}
      className="rounded-md bg-foreground text-background px-4 py-2 text-sm font-medium disabled:opacity-50"
    >
      {pending ? "Bidding…" : "Place bid"}
    </button>
  );
}

export function BidForm({
  itemId,
  currentPrice,
}: {
  itemId: string;
  currentPrice: number;
}) {
  const [state, formAction] = useActionState(submitBid, initialState);

  // The smallest bid the server will accept: one tetri above the current
  // price. Used for the `min` attribute, which is a hint for the browser —
  // placeBid enforces the real rule.
  const minimum = (currentPrice + 1) / 100;

  return (
    <form action={formAction} className="mt-8 flex flex-col gap-3">
      <h2 className="text-sm font-medium">Place a bid</h2>

      {state.error && (
        <p
          role="alert"
          className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300"
        >
          {state.error}
        </p>
      )}

      {state.success && (
        <p
          role="status"
          className="rounded-md border border-green-600/40 bg-green-600/10 px-3 py-2 text-sm text-green-700 dark:text-green-300"
        >
          {state.success}
        </p>
      )}

      <input type="hidden" name="itemId" value={itemId} />

      <div className="flex items-end gap-3">
        <label className="flex flex-1 flex-col gap-1.5">
          <span className="text-sm opacity-70">
            Your bid (GEL) — more than {formatTetri(currentPrice)}
          </span>
          <input
            name="amount"
            type="number"
            step="0.01"
            min={minimum}
            required
            className="w-full rounded-md border border-black/15 dark:border-white/20 bg-transparent px-3 py-2 text-sm outline-none focus:border-black/50 dark:focus:border-white/50"
          />
        </label>

        <SubmitButton />
      </div>
    </form>
  );
}
