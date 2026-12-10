import { NextResponse, type NextRequest } from "next/server";

/**
 * Runs before a page is rendered, so it can send a real HTTP redirect.
 *
 * Why this exists: calling redirect() inside the page works, but only after
 * the response has already started streaming. At that point the status is
 * fixed at 200 and Next.js falls back to a `<meta http-equiv="refresh">`,
 * which leaves the visitor looking at the page for a second before moving.
 * Checking here happens before any of that.
 *
 * This only looks for the presence of a session cookie — it does not verify
 * it, because that would mean a database query on every request. A forged or
 * expired cookie gets past this and is caught by the page and, crucially, by
 * the Server Action, which is the check that actually protects the data.
 */
export function proxy(request: NextRequest) {
  /**
   * Better Auth's own getSessionCookie() helper was too strict here: it looks
   * for one exact cookie name, and so misses a `__Host-` prefix or a cookie
   * that has been split into numbered chunks. The full getSession() handles
   * both, which is why the header knew the visitor was signed in while this
   * check did not, and sent them to /sign-in anyway.
   *
   * Matching on the name is enough, because this is not the security check.
   */
  const hasSessionCookie = request.cookies
    .getAll()
    .some((cookie) => cookie.name.includes("session_token"));

  if (!hasSessionCookie) {
    return NextResponse.redirect(new URL("/sign-in", request.url));
  }
}

export const config = {
  // Only the pages that require a signed-in user.
  matcher: ["/items/new"],
};
