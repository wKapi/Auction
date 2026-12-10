import type { Metadata } from "next";
import { AuthForm } from "@/components/auth-form";

export const metadata: Metadata = {
  title: "Sign in",
};

export default function SignInPage() {
  return (
    <main className="mx-auto w-full max-w-sm px-6 py-12">
      <h1 className="mb-8 text-2xl font-semibold tracking-tight">Sign in</h1>
      <AuthForm mode="sign-in" />
    </main>
  );
}
