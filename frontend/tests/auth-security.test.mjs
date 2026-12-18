import test from "node:test";
import assert from "node:assert/strict";
import { loadSource } from "./source-loader.mjs";

test("Next headers include the required browser security headers", async () => {
  const config = loadSource("next.config.ts").default;
  const [{ headers }] = await config.headers();
  const values = Object.fromEntries(headers.map(({ key, value }) => [key, value]));
  assert.equal(values["X-Content-Type-Options"], "nosniff");
  assert.equal(values["Referrer-Policy"], "strict-origin-when-cross-origin");
  assert.match(values["Permissions-Policy"], /camera=\(\)/);
});

test("CSRF token is reused from the React Query session cache", async () => {
  const { authApi, registerAuthQueryClient } = loadSource("src/lib/auth-api.ts");
  registerAuthQueryClient({ getQueryData: () => ({ csrfToken: "cached-token" }) });
  const originalFetch = global.fetch;
  global.fetch = async () => { throw new Error("unexpected session refetch"); };
  try {
    assert.deepEqual(await authApi.csrfHeaders(), { "X-CSRF-Token": "cached-token" });
  } finally {
    global.fetch = originalFetch;
  }
});

test("archive write refreshes a cached CSRF token once after a 403", async () => {
  const calls = [];
  let refreshed = 0;
  const authApi = {
    csrfHeaders: async () => ({ "X-CSRF-Token": "stale" }),
    refreshCsrfHeaders: async () => {
      refreshed++;
      return { "X-CSRF-Token": "fresh" };
    },
  };
  const { archiveApi } = loadSource("src/lib/archive-api.ts", { "@/lib/auth-api": { authApi } });
  const originalFetch = global.fetch;
  global.fetch = async (_path, init) => {
    calls.push(init.headers["X-CSRF-Token"]);
    return new Response(calls.length === 1 ? '{"detail":"Invalid CSRF"}' : '{"encoder":"ready"}', {
      status: calls.length === 1 ? 403 : 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    assert.deepEqual(await archiveApi.prewarm(), { encoder: "ready" });
    assert.deepEqual(calls, ["stale", "fresh"]);
    assert.equal(refreshed, 1);
  } finally {
    global.fetch = originalFetch;
  }
});

test("Next headers include a Content-Security-Policy header", async () => {
  const config = loadSource("next.config.ts").default;
  const [{ headers }] = await config.headers();
  const values = Object.fromEntries(headers.map(({ key, value }) => [key, value]));
  assert.match(values["Content-Security-Policy"] ?? "", /default-src 'self'/);
  assert.match(values["Content-Security-Policy"] ?? "", /frame-ancestors 'none'/);
  assert.match(values["Content-Security-Policy"] ?? "", /object-src 'none'/);
});
