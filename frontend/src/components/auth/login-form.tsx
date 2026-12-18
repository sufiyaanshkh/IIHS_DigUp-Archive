"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import {
  AuthDivider,
  AuthField,
  AuthHeading,
  AuthSubmit,
  DemoNotice,
  MicrosoftButton,
  PasswordField,
} from "@/components/auth/auth-primitives";
import { authApi } from "@/lib/auth-api";

const signInErrors: Record<string, string> = {
  sign_in_failed: "Microsoft sign-in could not be completed. Try again or contact IIHS IT.",
  sign_in_unavailable: "Microsoft sign-in is temporarily unavailable. Try again later.",
};

export function LoginForm({ errorCode }: { errorCode?: string }) {
  const [loading, setLoading] = useState(false);
  const [localError, setLocalError] = useState("");
  const error =
    localError ||
    (errorCode ? signInErrors[errorCode] ?? "Your IIHS account could not be verified." : "");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setLoading(true);
    setLocalError("");
    try {
      const result = await authApi.localLogin(
        String(data.get("email")),
        String(data.get("password")),
      );
      window.location.replace(result.password_change_required ? "/change-password" : "/archive");
    } catch (reason) {
      setLocalError(reason instanceof Error ? reason.message : "Sign-in failed.");
      setLoading(false);
    }
  }

  return (
    <div className="auth-form-content">
      <AuthHeading
        eyebrow="Welcome back"
        title="Sign in to your archive"
        description="Use your IIHS account or local demo account."
      />
      <MicrosoftButton
        loading={loading}
        onClick={() => {
          setLoading(true);
          window.location.replace("/auth/microsoft/start");
        }}
      />
      <AuthDivider />
      <form className="auth-form" onSubmit={submit}>
        <AuthField name="email" label="Email" type="email" autoComplete="username" required />
        <PasswordField
          name="password"
          label="Password"
          autoComplete="current-password"
          required
        />
        <AuthSubmit loading={loading}>Sign in</AuthSubmit>
      </form>
      {error ? (
        <div className="mt-4">
          <DemoNotice kind="error">{error}</DemoNotice>
        </div>
      ) : null}
      <div className="mt-6 border-t border-rule-grey/40 pt-5 text-center">
        <Link
          href="/register"
          className="inline-flex h-10 w-full items-center justify-center rounded-[5px] border border-brick/40 bg-white px-4 text-sm font-medium text-brick transition-colors duration-150 hover:border-brick hover:bg-sand-light focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
        >
          Create an account
        </Link>
        <p className="mt-2 text-xs text-ink/60">
          New accounts are reviewed and approved by an administrator.
        </p>
      </div>
    </div>
  );
}
