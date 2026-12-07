import test from "node:test";
import assert from "node:assert/strict";
import { loadSource } from "./source-loader.mjs";

function loadProxy() {
  const rewrites = [];
  const nextCalls = [];
  const mod = loadSource("src/proxy.ts", {
    "next/server": {
      NextResponse: {
        rewrite: (url) => {
          rewrites.push(String(url));
          return { type: "rewrite", url: String(url), headers: new Headers() };
        },
        next: (init) => {
          const response = { type: "next", init, headers: new Headers() };
          nextCalls.push(response);
          return response;
        },
      },
    },
  });
  return { proxy: mod.proxy, config: mod.config, rewrites, nextCalls };
}

function makeRequest(pathname, search = "") {
  return {
    nextUrl: { pathname, search },
    headers: new Headers(),
  };
}

test("proxy rewrites /api/*, /auth/*, and /healthz to ARCHIVE_API_ORIGIN", () => {
  const prevOrigin = process.env.ARCHIVE_API_ORIGIN;
  process.env.ARCHIVE_API_ORIGIN = "http://127.0.0.1:8123/";
  try {
    const { proxy, rewrites } = loadProxy();
    proxy(makeRequest("/api/search", "?q=urban"));
    proxy(makeRequest("/auth/me", ""));
    proxy(makeRequest("/healthz", ""));
    assert.deepEqual(rewrites, [
      "http://127.0.0.1:8123/api/search?q=urban",
      "http://127.0.0.1:8123/auth/me",
      "http://127.0.0.1:8123/healthz",
    ]);
  } finally {
    if (prevOrigin === undefined) delete process.env.ARCHIVE_API_ORIGIN;
    else process.env.ARCHIVE_API_ORIGIN = prevOrigin;
  }
});

test("proxy emits production CSP aligned with next.config.ts without strict-dynamic blocking static chunks", () => {
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const { proxy } = loadProxy();
    const res = proxy(makeRequest("/register"));
    assert.equal(res.type, "next");
    const csp = res.headers.get("Content-Security-Policy");
    assert.ok(csp, "response should set Content-Security-Policy");
    assert.equal(res.init, undefined, "proxy should not inject unused CSP request headers");
    assert.equal(res.headers.get("X-Frame-Options"), "DENY");

    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self' 'unsafe-inline'(?:;|$)/);
    assert.doesNotMatch(csp, /'strict-dynamic'/);
    assert.doesNotMatch(csp, /'nonce-/);
    assert.doesNotMatch(csp, /'unsafe-eval'/);
    assert.match(csp, /style-src 'self' 'unsafe-inline'/);
    assert.match(csp, /img-src 'self' data: blob:/);
    assert.match(csp, /media-src 'self' blob:/);
    assert.match(csp, /font-src 'self'/);
    assert.match(csp, /connect-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /base-uri 'self'/);
    assert.match(csp, /form-action 'self'/);
  } finally {
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
  }
});

test("proxy allows unsafe-eval only in development mode", () => {
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  try {
    const { proxy } = loadProxy();
    const res = proxy(makeRequest("/archive"));
    const csp = res.headers.get("Content-Security-Policy");
    assert.match(csp, /script-src 'self' 'unsafe-inline' 'unsafe-eval'/);
    assert.doesNotMatch(csp, /'strict-dynamic'/);
  } finally {
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
  }
});
