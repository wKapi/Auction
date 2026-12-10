import Link from "next/link";
import { getSession } from "@/lib/session";
import { SignOutButton } from "./sign-out-button";

/**
 * Reads the session on the server, so the correct links are in the HTML on
 * first paint — no flash of "Sign in" for someone who is already signed in.
 */
export async function SiteHeader() {
  const session = await getSession();

  return (
    <nav className="flex items-center gap-4 text-sm">
      {session ? (
        <>
          <span className="opacity-70">{session.user.name || session.user.email}</span>
          <SignOutButton />
        </>
      ) : (
        <>
          <Link href="/sign-in" className="opacity-70 hover:opacity-100">
            Sign in
          </Link>
          <Link
            href="/sign-up"
            className="rounded-md bg-foreground text-background px-3 py-1.5 font-medium"
          >
            Sign up
          </Link>
        </>
      )}
    </nav>
  );
}
