"use client";

import { useState, type FormEvent } from "react";
import {
  AuthHeading,
  AuthSubmit,
  DemoNotice,
  PasswordField,
} from "@/components/auth/auth-primitives";
import { authApi } from "@/lib/auth-api";
import { passwordSchema } from "@/lib/auth-schemas";

export function ChangePasswordForm() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const password = String(data.get("newPassword"));
    if (password !== data.get("confirmPassword")) {
      setError("New passwords do not match.");
      return;
    }
    const validation = passwordSchema.safeParse(password);
    if (!validation.success) {
      setError(validation.error.issues[0]?.message ?? "Invalid password.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await authApi.changePassword(String(data.get("currentPassword")), password);
      window.location.replace("/archive");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Password could not be changed.");
      setBusy(false);
    }
  }

  return (
    <div className="auth-form-content">
      <AuthHeading
        eyebrow="Account security"
        title="Change your password"
        description="Use 8–128 characters, including a letter, number and special character."
      />
      <form className="auth-form" onSubmit={submit}>
        <PasswordField
          name="currentPassword"
          label="Temporary password"
          autoComplete="current-password"
          required
        />
        <PasswordField
          name="newPassword"
          label="New password"
          autoComplete="new-password"
          required
        />
        <PasswordField
          name="confirmPassword"
          label="Confirm new password"
          autoComplete="new-password"
          required
        />
        {error ? <DemoNotice kind="error">{error}</DemoNotice> : null}
        <AuthSubmit loading={busy}>Change password</AuthSubmit>
      </form>
    </div>
  );
}
