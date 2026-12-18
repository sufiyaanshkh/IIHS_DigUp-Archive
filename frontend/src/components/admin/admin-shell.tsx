"use client";

import Link from "next/link";
import { ArrowLeft, KeyRound } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { adminApi, type AdminRole, type AdminUser, type AuditEvent, type RegistrationConfig } from "@/lib/admin-api";
import { SessionActions } from "@/components/auth/session-actions";
import { Button } from "@/components/ui/button";

const fieldClass =
  "h-9 w-full rounded-md border border-rule-grey/55 bg-white px-2.5 text-sm text-ink outline-none transition-colors focus:border-brick focus:ring-2 focus:ring-brick/15 disabled:bg-sand-light/60 disabled:text-ink/55";
const labelClass = "grid gap-1 text-xs font-medium text-ink/70";
const allRoles: AdminRole[] = ["SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR", "REVIEWER", "EMPLOYEE"];
const statuses: AdminUser["status"][] = ["ACTIVE", "SUSPENDED", "DEACTIVATED", "LOCKED"];

const roleLabels: Record<AdminRole, string> = {
  SUPER_ADMIN: "Super admin",
  ADMIN: "Admin",
  ARCHIVE_OPERATOR: "Archive operator",
  REVIEWER: "Reviewer",
  EMPLOYEE: "Employee",
};

const statusMeta: Record<AdminUser["status"], { label: string; tone: string }> = {
  ACTIVE: { label: "Active", tone: "border-emerald-800/20 bg-emerald-50/80 text-emerald-900" },
  SUSPENDED: { label: "Suspended", tone: "border-amber-800/25 bg-amber-50 text-amber-950" },
  DEACTIVATED: { label: "Deactivated", tone: "border-rule-grey/45 bg-sand-light text-ink/70" },
  LOCKED: { label: "Locked", tone: "border-brick/30 bg-brick/5 text-brick" },
};

function outcomeTone(outcome: string): string {
  const normalized = outcome.toLowerCase();
  if (normalized.includes("fail") || normalized.includes("deny") || normalized.includes("error")) {
    return "border-brick/30 bg-brick/5 text-brick";
  }
  if (normalized.includes("ok") || normalized.includes("success") || normalized.includes("allow")) {
    return "border-emerald-800/20 bg-emerald-50/80 text-emerald-900";
  }
  return "border-rule-grey/45 bg-sand-light text-ink/75";
}

export function AdminShell({ isSuperAdmin }: { isSuperAdmin: boolean }) {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [auditPage, setAuditPage] = useState(1);
  const AUDIT_PAGE_SIZE = 12;
  const [registration, setRegistration] = useState<RegistrationConfig | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const roles = isSuperAdmin ? allRoles : allRoles.filter((role) => role === "EMPLOYEE" || role === "ARCHIVE_OPERATOR");

  const refresh = useCallback(async () => {
    const userData = await adminApi.users();
    setUsers(userData.users);
    if (isSuperAdmin) {
      const [audit, config] = await Promise.all([adminApi.audit(), adminApi.registration()]);
      setEvents(audit.events);
      setRegistration(config);
    }
  }, [isSuperAdmin]);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const userData = await adminApi.users();
        if (active) setUsers(userData.users);
        if (isSuperAdmin) {
          const [audit, config] = await Promise.all([adminApi.audit(), adminApi.registration()]);
          if (active) {
            setEvents(audit.events);
            setRegistration(config);
          }
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "Administration is unavailable.");
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [isSuperAdmin]);

  async function perform(action: () => Promise<unknown>, message: string): Promise<boolean> {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      await refresh();
      setNotice(message);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The operation failed.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const role = String(data.get("role"));
    if (!roles.some((item) => item === role)) {
      setError("Choose an allowed role.");
      return;
    }
    const selectedRole = roles.find((item) => item === role);
    if (!selectedRole) return;
    const success = await perform(
      () =>
        adminApi.create({
          display_name: String(data.get("name")),
          email: String(data.get("email")),
          role: selectedRole,
          temporary_password: String(data.get("password")),
        }),
      "User created. They must change their temporary password at first sign-in.",
    );
    if (success) form.reset();
  }

  const totalAuditPages = Math.max(1, Math.ceil(events.length / AUDIT_PAGE_SIZE));
  const currentAuditPage = Math.min(auditPage, totalAuditPages);
  const startIdx = (currentAuditPage - 1) * AUDIT_PAGE_SIZE;
  const pageEvents = events.slice(startIdx, startIdx + AUDIT_PAGE_SIZE);

  return (
    <main className="min-h-screen bg-sand-light p-2 sm:p-4">
      <section className="mx-auto flex min-h-[calc(100dvh-16px)] w-full max-w-[1440px] flex-col overflow-hidden rounded-xl border border-rule-grey/60 bg-white shadow-[0_12px_40px_rgba(34,34,34,0.08)] sm:min-h-[calc(100dvh-32px)]">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-rule-grey/45 bg-warm-sand/55 px-5 py-4 sm:px-8">
          <div className="min-w-0">
            <Link
              href="/archive"
              className="inline-flex items-center gap-2 text-xs font-medium text-ink/65 transition-colors hover:text-brick focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
            >
              <ArrowLeft aria-hidden="true" className="size-4" strokeWidth={1.6} />
              Back to archive
            </Link>
            <h1 className="mt-2 font-serif text-2xl font-medium tracking-tight text-ink">Administration</h1>
            <p className="mt-1 text-sm text-ink/65">Manage authorised users and shared archive access</p>
          </div>
          <SessionActions />
        </header>

        <div className="flex-1 space-y-6 p-5 sm:p-8">
          {error ? (
            <p role="alert" className="rounded-md border border-brick/30 bg-brick/5 px-4 py-3 text-xs leading-5 text-brick">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p role="status" className="rounded-md border border-emerald-800/20 bg-emerald-50/70 px-4 py-3 text-xs leading-5 text-emerald-900">
              {notice}
            </p>
          ) : null}

          <section
            aria-labelledby="create-user"
            className="overflow-hidden rounded-lg border border-rule-grey/45 bg-white"
          >
            <div className="border-b border-rule-grey/35 bg-sand-light/45 px-5 py-4">
              <h2 id="create-user" className="text-sm font-semibold text-ink">
                Create a local account
              </h2>
              <p className="mt-1 text-xs leading-5 text-ink/60">
                Use 8–128 characters, including a letter, number and special character. Share the temporary password
                securely; the user must change it at first sign-in.
              </p>
            </div>
            <form onSubmit={create} className="grid max-w-4xl gap-4 px-5 py-4 md:grid-cols-2">
              <label className={labelClass}>
                Name
                <input className={fieldClass} name="name" minLength={2} maxLength={120} required />
              </label>
              <label className={labelClass}>
                Email
                <input className={fieldClass} name="email" type="email" maxLength={254} required />
              </label>
              <label className={labelClass}>
                Role
                <select className={fieldClass} name="role" defaultValue="EMPLOYEE">
                  {roles.map((role) => (
                    <option key={role} value={role}>
                      {roleLabels[role]}
                    </option>
                  ))}
                </select>
              </label>
              <label className={labelClass}>
                Temporary password
                <input
                  className={fieldClass}
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  required
                />
              </label>
              <div className="pt-1 md:col-span-2">
                <Button type="submit" size="small" disabled={busy}>
                  Create account
                </Button>
              </div>
            </form>
          </section>

          <section
            aria-labelledby="users-heading"
            className="overflow-hidden rounded-lg border border-rule-grey/45 bg-white"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-grey/35 bg-sand-light/45 px-5 py-4">
              <div>
                <h2 id="users-heading" className="text-sm font-semibold text-ink">
                  Users
                </h2>
                <p className="mt-0.5 text-xs text-ink/60">
                  Update account roles, access status, and local temporary passwords.
                </p>
              </div>
              <span className="font-mono text-xs font-medium text-ink/65 tabular-nums">
                {users.length.toLocaleString("en-US")} {users.length === 1 ? "account" : "accounts"}
              </span>
            </div>

            {users.length === 0 ? (
              <p className="px-5 py-6 text-xs text-ink/60">No user accounts found.</p>
            ) : (
              <div>
                <div className="hidden grid-cols-[minmax(0,1.2fr)_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,0.9fr)_auto] gap-3 border-b border-rule-grey/35 bg-sand-light/70 px-5 py-2.5 text-xs font-medium text-ink/65 lg:grid">
                  <span>Name</span>
                  <span>Email &amp; identity</span>
                  <span>Role</span>
                  <span>Status</span>
                  <span className="text-right">Actions</span>
                </div>
                <div className="divide-y divide-rule-grey/30">
                  {users.map((user) => (
                    <UserEditor
                      key={user.id}
                      user={user}
                      roles={roles}
                      busy={busy}
                      onSave={(body) => perform(() => adminApi.update(user.id, body), "Account updated.")}
                      onReset={(password) =>
                        perform(
                          () => adminApi.resetPassword(user.id, password),
                          "Temporary password set; existing sessions were revoked.",
                        )
                      }
                    />
                  ))}
                </div>
              </div>
            )}
          </section>

          {isSuperAdmin && registration ? (
            <section className="overflow-hidden rounded-lg border border-rule-grey/45 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule-grey/35 bg-sand-light/45 px-5 py-4">
                <div>
                  <h2 className="text-sm font-semibold text-ink">Demo registration</h2>
                  <p className="mt-1 text-xs text-ink/60">
                    {registration.deployment_allowed
                      ? "Super Admin controls registration for this deployment."
                      : "The deployment has not allowed demo registration."}
                  </p>
                </div>
                <span
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                    registration.effective
                      ? "border-emerald-800/20 bg-emerald-50/80 text-emerald-900"
                      : "border-rule-grey/45 bg-white text-ink/70"
                  }`}
                >
                  {registration.effective ? "Enabled" : "Disabled"}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                <p className="text-xs text-ink/65">
                  Currently {registration.effective ? "enabled" : "disabled"}.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="small"
                  disabled={busy || (!registration.deployment_allowed && !registration.enabled)}
                  onClick={() =>
                    void perform(
                      () => adminApi.setRegistration(!registration.enabled),
                      "Registration setting updated.",
                    )
                  }
                >
                  {registration.enabled ? "Disable registration" : "Enable registration"}
                </Button>
              </div>
            </section>
          ) : null}

          {isSuperAdmin ? (
            <section className="overflow-hidden rounded-lg border border-rule-grey/45 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-grey/35 bg-sand-light/45 px-5 py-4">
                <div>
                  <h2 className="text-sm font-semibold text-ink">Recent audit events</h2>
                  <p className="mt-0.5 text-xs text-ink/60">Append-only security and account activity log.</p>
                </div>
                <span className="font-mono text-xs text-ink/65 tabular-nums">
                  {events.length
                    ? `Showing ${(startIdx + 1).toLocaleString("en-US")}–${Math.min(
                        startIdx + AUDIT_PAGE_SIZE,
                        events.length,
                      ).toLocaleString("en-US")} of ${events.length.toLocaleString("en-US")}`
                    : "No audit events"}
                </span>
              </div>

              {events.length === 0 ? (
                <p className="px-5 py-6 text-xs text-ink/60">No audit events recorded yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-rule-grey/35 bg-sand-light/60 text-ink/65">
                        <th className="px-4 py-2.5 font-medium">Action</th>
                        <th className="px-4 py-2.5 font-medium">Outcome</th>
                        <th className="px-4 py-2.5 font-medium">Actor</th>
                        <th className="px-4 py-2.5 font-medium">Target</th>
                        <th className="px-4 py-2.5 text-right font-medium">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rule-grey/25 bg-white">
                      {pageEvents.map((event) => (
                        <tr key={event.id} className="hover:bg-sand-light/40">
                          <td className="px-4 py-2.5 font-mono font-medium text-ink">{event.action}</td>
                          <td className="px-4 py-2.5">
                            <span className={`inline-flex rounded border px-2 py-0.5 text-xs font-medium ${outcomeTone(event.outcome)}`}>
                              {event.outcome}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 font-mono text-ink/70">{event.actor_user_id ?? "system"}</td>
                          <td className="px-4 py-2.5 font-mono text-ink/60">{event.target_user_id ?? "—"}</td>
                          <td className="px-4 py-2.5 text-right font-mono text-ink/65 tabular-nums">
                            {event.timestamp}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {totalAuditPages > 1 ? (
                <div className="flex items-center justify-between gap-2 border-t border-rule-grey/35 bg-sand-light/35 px-5 py-3 text-xs">
                  <Button
                    type="button"
                    variant="outline"
                    size="small"
                    disabled={currentAuditPage <= 1}
                    onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                  >
                    Previous
                  </Button>
                  <span className="font-mono text-ink/65 tabular-nums">
                    Page {currentAuditPage} of {totalAuditPages}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="small"
                    disabled={currentAuditPage >= totalAuditPages}
                    onClick={() => setAuditPage((p) => Math.min(totalAuditPages, p + 1))}
                  >
                    Next
                  </Button>
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      </section>
    </main>
  );
}

function UserEditor({
  user,
  roles,
  busy,
  onSave,
  onReset,
}: {
  user: AdminUser;
  roles: AdminRole[];
  busy: boolean;
  onSave: (body: { display_name: string; email?: string; role: AdminRole; status: AdminUser["status"] }) => Promise<boolean>;
  onReset: (password: string) => Promise<boolean>;
}) {
  const [showReset, setShowReset] = useState(false);
  const roleEditable = roles.includes(user.role);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const role = roleEditable ? roles.find((item) => item === data.get("role")) : user.role;
    const status = statuses.find((item) => item === data.get("status"));
    if (!role || !status) return;
    const email = String(data.get("email"));
    await onSave({
      display_name: String(data.get("name")),
      ...(user.identity === "local" ? { email } : {}),
      role,
      status,
    });
  }

  async function reset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = String(new FormData(form).get("temporaryPassword"));
    if (await onReset(password)) {
      form.reset();
      setShowReset(false);
    }
  }

  const badge = statusMeta[user.status];

  return (
    <div className="px-5 py-4 transition-colors hover:bg-sand-light/30">
      {user.status_change_reason === "pending_registration_approval" ? (
        <p className="mb-3 rounded-md border border-amber-800/25 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-950">
          Registration awaiting administrator approval. Set status to Active to approve.
        </p>
      ) : null}

      <form
        key={`${user.display_name}:${user.email}:${user.role}:${user.status}`}
        onSubmit={save}
        className="grid items-end gap-3 md:grid-cols-2 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,0.9fr)_auto]"
      >
        <label className={labelClass}>
          <span className="lg:sr-only">Name</span>
          <input
            className={fieldClass}
            name="name"
            defaultValue={user.display_name}
            minLength={2}
            maxLength={120}
            required
          />
        </label>

        <label className={labelClass}>
          <span className="flex items-center justify-between gap-2 lg:sr-only">
            <span>Email</span>
            <span className="font-mono text-[11px] text-ink/50">{user.identity}</span>
          </span>
          <div className="flex items-center gap-2">
            <input
              className={fieldClass}
              name="email"
              type="email"
              defaultValue={user.email}
              disabled={user.identity === "entra"}
              required
            />
            <span className="hidden shrink-0 rounded border border-rule-grey/40 bg-sand-light px-2 py-1 font-mono text-[11px] text-ink/65 lg:inline-flex">
              {user.identity}
            </span>
          </div>
        </label>

        <label className={labelClass}>
          <span className="lg:sr-only">Role</span>
          {roleEditable ? (
            <select className={fieldClass} name="role" defaultValue={user.role}>
              {roles.map((role) => (
                <option key={role} value={role}>
                  {roleLabels[role]}
                </option>
              ))}
            </select>
          ) : (
            <select
              className={fieldClass}
              name="role"
              value={user.role}
              disabled
              aria-label={`Role: ${roleLabels[user.role]} (read-only)`}
            >
              <option value={user.role}>{roleLabels[user.role]}</option>
            </select>
          )}
        </label>

        <label className={labelClass}>
          <span className="lg:sr-only">Status</span>
          <div className="flex items-center gap-2">
            <select className={fieldClass} name="status" defaultValue={user.status}>
              {statuses.map((status) => (
                <option key={status} value={status}>
                  {statusMeta[status].label}
                </option>
              ))}
            </select>
            <span
              className={`hidden shrink-0 rounded border px-2 py-0.5 text-[11px] font-medium xl:inline-flex ${badge.tone}`}
            >
              {badge.label}
            </span>
          </div>
        </label>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="submit" variant="outline" size="small" disabled={busy}>
            Save changes
          </Button>
          {user.identity === "local" ? (
            <Button
              type="button"
              variant="ghost"
              size="small"
              disabled={busy}
              aria-expanded={showReset}
              onClick={() => setShowReset((current) => !current)}
            >
              <KeyRound aria-hidden="true" className="size-3.5" strokeWidth={1.6} />
              Reset password
            </Button>
          ) : null}
        </div>
      </form>

      {user.identity === "local" && showReset ? (
        <form
          onSubmit={reset}
          className="mt-3 flex flex-wrap items-end gap-3 rounded-md border border-rule-grey/35 bg-sand-light/60 px-4 py-3"
        >
          <label className={`${labelClass} min-w-[240px] flex-1 max-w-sm`}>
            New temporary password
            <input
              className={fieldClass}
              name="temporaryPassword"
              type="password"
              autoComplete="new-password"
              required
            />
          </label>
          <div className="flex items-center gap-2">
            <Button type="submit" size="small" disabled={busy}>
              Set temporary password
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="small"
              disabled={busy}
              onClick={() => setShowReset(false)}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
