import test from "node:test";
import assert from "node:assert/strict";
import { loadSource } from "./source-loader.mjs";

test("adminApi refreshes CSRF token and retries once on 403 for mutations", async () => {
  const calls = [];
  let refreshed = 0;
  const authApi = {
    csrfHeaders: async () => ({ "X-CSRF-Token": "stale-admin" }),
    refreshCsrfHeaders: async () => {
      refreshed++;
      return { "X-CSRF-Token": "fresh-admin" };
    },
  };
  const { adminApi } = loadSource("src/lib/admin-api.ts", { "@/lib/auth-api": { authApi } });
  const originalFetch = global.fetch;
  global.fetch = async (path, init) => {
    calls.push({ path, method: init.method, csrf: init.headers["X-CSRF-Token"] });
    return new Response(
      calls.length === 1 ? '{"detail":"Invalid CSRF token"}' : '{"enabled":true}',
      {
        status: calls.length === 1 ? 403 : 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  };
  try {
    const result = await adminApi.setRegistration(true);
    assert.deepEqual(result, { enabled: true });
    assert.equal(refreshed, 1);
    assert.deepEqual(calls, [
      { path: "/api/admin/registration", method: "PUT", csrf: "stale-admin" },
      { path: "/api/admin/registration", method: "PUT", csrf: "fresh-admin" },
    ]);
  } finally {
    global.fetch = originalFetch;
  }
});

test("adminApi stops after one CSRF retry and handles non-JSON error responses without SyntaxError", async () => {
  let refreshed = 0;
  let attempts = 0;
  const authApi = {
    csrfHeaders: async () => ({ "X-CSRF-Token": "stale" }),
    refreshCsrfHeaders: async () => {
      refreshed++;
      return { "X-CSRF-Token": "still-bad" };
    },
  };
  const { adminApi } = loadSource("src/lib/admin-api.ts", { "@/lib/auth-api": { authApi } });
  const originalFetch = global.fetch;
  global.fetch = async () => {
    attempts++;
    return new Response("<html><body>502 Bad Gateway</body></html>", {
      status: attempts === 1 ? 403 : 502,
      headers: { "Content-Type": "text/html" },
    });
  };
  try {
    await assert.rejects(
      adminApi.resetPassword("user-1", "TempPass!123"),
      (error) => {
        assert.ok(error instanceof Error);
        assert.ok(!(error instanceof SyntaxError));
        assert.equal(error.message, "Request failed (502)");
        return true;
      },
    );
    assert.equal(attempts, 2);
    assert.equal(refreshed, 1);
  } finally {
    global.fetch = originalFetch;
  }
});

test("facesApi refreshes CSRF token and retries once on 403 for mutations", async () => {
  const calls = [];
  let refreshed = 0;
  const authApi = {
    csrfHeaders: async () => ({ "X-CSRF-Token": "stale-faces" }),
    refreshCsrfHeaders: async () => {
      refreshed++;
      return { "X-CSRF-Token": "fresh-faces" };
    },
  };
  const { facesApi } = loadSource("src/lib/faces-api.ts", { "@/lib/auth-api": { authApi } });
  const originalFetch = global.fetch;
  global.fetch = async (path, init) => {
    calls.push({ path, method: init.method, csrf: init.headers["X-CSRF-Token"] });
    return new Response(
      calls.length === 1 ? '{"detail":"Invalid CSRF token"}' : '{"text":"Updated notice"}',
      {
        status: calls.length === 1 ? 403 : 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  };
  try {
    const result = await facesApi.saveNotice("Updated notice");
    assert.deepEqual(result, { text: "Updated notice" });
    assert.equal(refreshed, 1);
    assert.deepEqual(calls, [
      { path: "/api/faces/notice", method: "PUT", csrf: "stale-faces" },
      { path: "/api/faces/notice", method: "PUT", csrf: "fresh-faces" },
    ]);
  } finally {
    global.fetch = originalFetch;
  }
});

test("facesApi handles non-JSON 503 error responses without throwing SyntaxError", async () => {
  const authApi = {
    csrfHeaders: async () => ({ "X-CSRF-Token": "token" }),
    refreshCsrfHeaders: async () => ({ "X-CSRF-Token": "fresh" }),
  };
  const { facesApi, FaceApiError } = loadSource("src/lib/faces-api.ts", { "@/lib/auth-api": { authApi } });
  const originalFetch = global.fetch;
  global.fetch = async () => new Response("<html><body>Service Unavailable</body></html>", {
    status: 503,
    headers: { "Content-Type": "text/html" },
  });
  try {
    await assert.rejects(
      facesApi.status(),
      (error) => {
        assert.ok(error instanceof FaceApiError);
        assert.ok(!(error instanceof SyntaxError));
        assert.equal(error.status, 503);
        assert.equal(error.message, "Request failed (503)");
        return true;
      },
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test("authApi.changePassword refreshes CSRF token and retries once on 403", async () => {
  const { authApi, registerAuthQueryClient } = loadSource("src/lib/auth-api.ts");
  let cachedSession = { csrfToken: "stale-pw" };
  registerAuthQueryClient({
    getQueryData: () => cachedSession,
    setQueryData: (_key, value) => { cachedSession = value; },
  });
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (path, init) => {
    calls.push({ path, csrf: init?.headers?.["X-CSRF-Token"] ?? null });
    if (path === "/auth/session") {
      return new Response(JSON.stringify({
        id: "u1",
        display_name: "Test User",
        email: "test@example.com",
        role: "EMPLOYEE",
        status: "ACTIVE",
        password_change_required: false,
      }), {
        status: 200,
        headers: { "Content-Type": "application/json", "x-csrf-token": "fresh-pw" },
      });
    }
    const isFirstChange = calls.filter((c) => c.path === "/auth/local/change-password").length === 1;
    return new Response(isFirstChange ? '{"detail":"Invalid CSRF"}' : "{}", {
      status: isFirstChange ? 403 : 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    await authApi.changePassword("old-secret", "New-Secret!123");
    assert.deepEqual(calls, [
      { path: "/auth/local/change-password", csrf: "stale-pw" },
      { path: "/auth/session", csrf: null },
      { path: "/auth/local/change-password", csrf: "fresh-pw" },
    ]);
    assert.equal(cachedSession.csrfToken, "fresh-pw");
  } finally {
    global.fetch = originalFetch;
  }
});

test("authApi.logout refreshes CSRF token and retries once on 403", async () => {
  const { authApi, registerAuthQueryClient } = loadSource("src/lib/auth-api.ts");
  let removedKey = null;
  registerAuthQueryClient({
    getQueryData: () => ({ csrfToken: "stale-logout" }),
    setQueryData: () => {},
    removeQueries: ({ queryKey }) => { removedKey = queryKey; },
  });
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (path, init) => {
    calls.push({ path, csrf: init?.headers?.["X-CSRF-Token"] ?? null });
    if (path === "/auth/session") {
      return new Response(JSON.stringify({
        id: "u1",
        display_name: "Test User",
        email: "test@example.com",
        role: "EMPLOYEE",
        status: "ACTIVE",
        password_change_required: false,
      }), {
        status: 200,
        headers: { "Content-Type": "application/json", "x-csrf-token": "fresh-logout" },
      });
    }
    const isFirstLogout = calls.filter((c) => c.path === "/auth/logout").length === 1;
    return new Response(isFirstLogout ? '{"detail":"Invalid CSRF"}' : null, {
      status: isFirstLogout ? 403 : 204,
    });
  };
  try {
    await authApi.logout("stale-logout");
    assert.deepEqual(calls, [
      { path: "/auth/logout", csrf: "stale-logout" },
      { path: "/auth/session", csrf: null },
      { path: "/auth/logout", csrf: "fresh-logout" },
    ]);
    assert.deepEqual(removedKey, ["auth-session"]);
  } finally {
    global.fetch = originalFetch;
  }
});

test("next.config.ts disables X-Powered-By and sets X-Frame-Options: DENY", async () => {
  const config = loadSource("next.config.ts").default;
  assert.equal(config.poweredByHeader, false);
  const [{ headers }] = await config.headers();
  const values = Object.fromEntries(headers.map(({ key, value }) => [key, value]));
  assert.equal(values["X-Frame-Options"], "DENY");
});
