import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/lib/auth";

/**
 * Every auth request — sign-up, sign-in, sign-out, session lookup — arrives
 * under /api/auth/... and is handled here. `[...all]` is a catch-all segment,
 * so one file covers all of them.
 */
export const { GET, POST } = toNextJsHandler(auth);
