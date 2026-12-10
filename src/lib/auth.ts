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
  /**
   * Better Auth refuses requests whose Origin it doesn't recognise — that is
   * what "Invalid origin" means. It is CSRF protection: without it, another
   * site could post to our auth routes using the visitor's cookies.
   *
   * Vercel serves this app on more than one hostname: the stable alias
   * (auction-wkapi.vercel.app) and a fresh one for every single deployment.
   * Trusting only BETTER_AUTH_URL means sign-up breaks on all the others.
   */
  trustedOrigins: [
    "http://localhost:3000",
    "https://*.vercel.app",
  ],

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
