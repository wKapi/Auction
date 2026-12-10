import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { nextCookies } from "better-auth/next-js";
import { prisma } from "./prisma";

/**
 * The auth server. It runs inside this app — there is no third-party service
 * holding the users; they live in our own Postgres, in the tables that
 * `npx auth@latest generate` added to schema.prisma.
 *
 * Reads BETTER_AUTH_SECRET (used to sign session cookies) and BETTER_AUTH_URL
 * from the environment. Both must also be set on the host for production.
 */
export const auth = betterAuth({
  // Reuses the same PrismaClient the rest of the app uses, so auth queries go
  // through the same connection pool.
  database: prismaAdapter(prisma, { provider: "postgresql" }),

  emailAndPassword: {
    enabled: true,
    // No inbox wired up yet, so skip verification mails for now. Turning this
    // on later means configuring an email sender.
    requireEmailVerification: false,
  },

  // Lets Server Actions set the session cookie. Must be last in the list.
  plugins: [nextCookies()],
});
