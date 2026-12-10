import { headers } from "next/headers";
import { auth } from "./auth";

/**
 * Reads the signed-in user on the server — in Server Components, Server
 * Actions and route handlers.
 *
 * It works by handing Better Auth the request's cookies, so it can only run
 * where there is a request. That also makes it runtime data: anything calling
 * it has to sit inside a <Suspense> boundary under Cache Components.
 *
 * Returns null when nobody is signed in.
 */
export async function getSession() {
  return auth.api.getSession({ headers: await headers() });
}
