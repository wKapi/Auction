import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";

/** Every user these tests make gets this domain, so cleanup can find them. */
const TEST_EMAIL_DOMAIN = "bidtest.invalid";

/**
 * Removes everything the tests created.
 *
 * Deleting the users cascades to their items, and deleting the items cascades
 * to the bids — see the onDelete: Cascade relations in schema.prisma — so one
 * delete is enough. Scoped by email domain rather than truncating, so the
 * test branch keeps whatever else happens to be in it.
 */
export async function resetDatabase() {
  await prisma.user.deleteMany({
    where: { email: { endsWith: `@${TEST_EMAIL_DOMAIN}` } },
  });
}

export async function createUser(name = "Tester") {
  // Better Auth owns User.id in the real app, so the column has no default
  // and the id has to be supplied here too.
  const id = randomUUID();

  return prisma.user.create({
    data: {
      id,
      name,
      email: `${id}@${TEST_EMAIL_DOMAIN}`,
      updatedAt: new Date(),
    },
  });
}

export async function createItem({
  sellerId,
  startingPrice = 1000,
  /** Minutes from now. Negative means the auction has already closed. */
  endsInMinutes = 60,
}: {
  sellerId: string;
  startingPrice?: number;
  endsInMinutes?: number;
}) {
  return prisma.item.create({
    data: {
      title: "Test auction",
      description: "",
      startingPrice,
      // An auction opens at its starting price, exactly as createItem does in
      // src/app/items/actions.ts.
      currentPrice: startingPrice,
      endsAt: new Date(Date.now() + endsInMinutes * 60_000),
      sellerId,
    },
  });
}
