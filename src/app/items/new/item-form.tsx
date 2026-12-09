"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { createItem, type CreateItemState } from "../actions";

const initialState: CreateItemState = { error: null };

const fieldClass =
  "w-full rounded-md border border-black/15 dark:border-white/20 bg-transparent px-3 py-2 text-sm outline-none focus:border-black/50 dark:focus:border-white/50";

function SubmitButton() {
  // Reports the pending state of the nearest parent <form>. This is why the
  // button lives in its own component.
  const { pending } = useFormStatus();

  return (
    <button
      type="submit"
      disabled={pending}
      className="rounded-md bg-foreground text-background px-4 py-2 text-sm font-medium disabled:opacity-50"
    >
      {pending ? "Creating…" : "Create auction"}
    </button>
  );
}

export function ItemForm() {
  const [state, formAction] = useActionState(createItem, initialState);

  return (
    <form action={formAction} className="flex flex-col gap-4">
      {state.error && (
        <p
          role="alert"
          className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300"
        >
          {state.error}
        </p>
      )}

      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">Title</span>
        <input name="title" required maxLength={200} className={fieldClass} />
      </label>

      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">Description</span>
        <textarea name="description" rows={4} className={fieldClass} />
      </label>

      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">Starting price (GEL)</span>
        <input
          name="startingPrice"
          type="number"
          step="0.01"
          min="0.01"
          required
          className={fieldClass}
        />
      </label>

      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">Ends at</span>
        <input
          name="endsAt"
          type="datetime-local"
          required
          className={fieldClass}
        />
      </label>

      <div className="pt-1">
        <SubmitButton />
      </div>
    </form>
  );
}
