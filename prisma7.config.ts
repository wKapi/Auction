import { config as loadEnv } from "dotenv";
import { defineConfig } from "prisma/config";

// Next.js keeps local secrets in .env.local, but the Prisma CLI does not know
// about that file. Load it explicitly so `prisma migrate` can see DATABASE_URL.
loadEnv({ path: ".env.local" });

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    // Migrations run DDL, so use Neon's direct (unpooled) connection.
    // The app itself uses the pooled DATABASE_URL — see src/lib/prisma.ts.
    url: process.env["DATABASE_URL_UNPOOLED"] ?? process.env["DATABASE_URL"],
  },
});
