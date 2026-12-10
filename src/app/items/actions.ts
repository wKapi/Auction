"use server";

import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { gelToTetri } from "@/lib/money";
import { getSession } from "@/lib/session";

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
    },
  });

  // redirect() works by throwing, so it must sit outside any try/catch that
  // would swallow it.
  redirect("/items");
}
