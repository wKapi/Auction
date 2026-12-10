"use client";

import { createAuthClient } from "better-auth/react";

/**
 * The browser half of Better Auth. It talks to /api/auth/... for us, so no
 * baseURL is needed — the auth server is this same app.
 *
 * `authClient.useSession()` is the hook for Client Components; Server
 * Components read the session with `auth.api.getSession()` instead.
 */
export const authClient = createAuthClient();
