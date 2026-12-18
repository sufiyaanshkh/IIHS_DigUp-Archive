import { authApi } from "@/lib/auth-api";

export type AdminRole = "SUPER_ADMIN" | "ADMIN" | "ARCHIVE_OPERATOR" | "REVIEWER" | "EMPLOYEE";
export type AdminUser = {
  id: string;
  display_name: string;
  email: string;
  role: AdminRole;
  status: "ACTIVE" | "DEACTIVATED" | "SUSPENDED" | "LOCKED";
  status_change_reason: string | null;
  identity: "entra" | "local";
};
export type AuditEvent = {
  id: string;
  timestamp: string;
  action: string;
  outcome: string;
  actor_user_id: string | null;
  target_user_id: string | null;
};
export type RegistrationConfig = { enabled: boolean; deployment_allowed: boolean; effective: boolean };

async function request<T>(path: string, method = "GET", body?: object): Promise<T> {
  const normalizedMethod = method.toUpperCase();
  const needsCsrf = normalizedMethod !== "GET" && normalizedMethod !== "HEAD";
  const csrfHeaders = needsCsrf ? await authApi.csrfHeaders() : {};
  const send = (headers: Record<string, string>) => fetch(path, {
    method, credentials: "same-origin", cache: "no-store",
    headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  let response = await send(csrfHeaders);
  if (needsCsrf && response.status === 403) {
    response = await send(await authApi.refreshCsrfHeaders());
  }
  if (response.status === 401 && typeof window !== "undefined") window.location.replace("/");
  if (!response.ok) {
    let detail = `Request failed (${response.status})`;
    try {
      const data = await response.json() as { detail?: unknown };
      if (typeof data.detail === "string") detail = data.detail;
    } catch { /* Keep the HTTP status as the fallback for non-JSON errors. */ }
    throw new Error(detail);
  }
  return response.json();
}

export const adminApi = {
  users: () => request<{ users: AdminUser[] }>("/api/admin/users"),
  create: (body: { email: string; display_name: string; role: AdminRole; temporary_password: string }) =>
    request<{ id: string }>("/api/admin/users", "POST", body),
  update: (id: string, body: { display_name: string; email?: string; role: AdminRole; status: AdminUser["status"] }) =>
    request<{ id: string }>(`/api/admin/users/${encodeURIComponent(id)}`, "PATCH", body),
  resetPassword: (id: string, temporaryPassword: string) =>
    request<{ message: string }>(`/api/admin/users/${encodeURIComponent(id)}/temporary-password`, "POST", { temporary_password: temporaryPassword }),
  audit: () => request<{ events: AuditEvent[] }>("/api/admin/audit"),
  registration: () => request<RegistrationConfig>("/api/admin/registration"),
  setRegistration: (enabled: boolean) => request<{ enabled: boolean }>("/api/admin/registration", "PUT", { enabled }),
};
