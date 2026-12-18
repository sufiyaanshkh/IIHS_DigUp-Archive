import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadSource } from "./source-loader.mjs";

function collectText(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join(" ");
  if (typeof node === "object" && node.props) return collectText(node.props.children);
  return "";
}

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  for (const child of [node.props?.children].flat(Infinity)) {
    const found = find(child, predicate);
    if (found) return found;
  }
  return null;
}

test("catalogApi.updateDrive refreshes CSRF token and retries once on 403", async () => {
  const calls = [];
  let refreshed = 0;
  const authApi = {
    csrfHeaders: async () => ({ "X-CSRF-Token": "stale-drive" }),
    refreshCsrfHeaders: async () => {
      refreshed++;
      return { "X-CSRF-Token": "fresh-drive" };
    },
  };
  const { catalogApi } = loadSource("src/lib/catalog-api.ts", { "@/lib/auth-api": { authApi } });
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    calls.push({ url, method: init.method, csrf: init.headers["X-CSRF-Token"] });
    return new Response(
      calls.length === 1 ? '{"detail":"Invalid CSRF token"}' : '{"drive":{"id":7,"health":"Good"}}',
      {
        status: calls.length === 1 ? 403 : 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  };
  try {
    const result = await catalogApi.updateDrive(7, { health: "Good" });
    assert.deepEqual(result, { drive: { id: 7, health: "Good" } });
    assert.equal(refreshed, 1);
    assert.deepEqual(calls, [
      { url: "/api/catalog/drives/7", method: "PATCH", csrf: "stale-drive" },
      { url: "/api/catalog/drives/7", method: "PATCH", csrf: "fresh-drive" },
    ]);
  } finally {
    global.fetch = originalFetch;
  }
});

test("catalogApi.updateSsd refreshes CSRF token and retries once on 403", async () => {
  const calls = [];
  let refreshed = 0;
  const authApi = {
    csrfHeaders: async () => ({ "X-CSRF-Token": "stale-ssd" }),
    refreshCsrfHeaders: async () => {
      refreshed++;
      return { "X-CSRF-Token": "fresh-ssd" };
    },
  };
  const { catalogApi } = loadSource("src/lib/catalog-api.ts", { "@/lib/auth-api": { authApi } });
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    calls.push({ url, method: init.method, csrf: init.headers["X-CSRF-Token"] });
    return new Response(
      calls.length === 1 ? '{"detail":"Invalid CSRF token"}' : '{"ssd":{"id":3,"status":"IN USE"}}',
      {
        status: calls.length === 1 ? 403 : 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  };
  try {
    const result = await catalogApi.updateSsd(3, { status: "IN USE", assigned_to: "Asha" });
    assert.deepEqual(result, { ssd: { id: 3, status: "IN USE" } });
    assert.equal(refreshed, 1);
    assert.deepEqual(calls, [
      { url: "/api/catalog/ssds/3", method: "PATCH", csrf: "stale-ssd" },
      { url: "/api/catalog/ssds/3", method: "PATCH", csrf: "fresh-ssd" },
    ]);
  } finally {
    global.fetch = originalFetch;
  }
});

test("catalogApi.importWorkbook sends FormData and retries once on 403 CSRF failure", async () => {
  const calls = [];
  let refreshed = 0;
  const authApi = {
    csrfHeaders: async () => ({ "X-CSRF-Token": "stale-import" }),
    refreshCsrfHeaders: async () => {
      refreshed++;
      return { "X-CSRF-Token": "fresh-import" };
    },
  };
  const { catalogApi } = loadSource("src/lib/catalog-api.ts", { "@/lib/auth-api": { authApi } });
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    calls.push({
      url,
      method: init.method,
      csrf: init.headers["X-CSRF-Token"],
      isFormData: init.body instanceof FormData,
      hasContentType: "Content-Type" in init.headers,
    });
    return new Response(
      calls.length === 1
        ? '{"detail":"Invalid CSRF token"}'
        : '{"import":{"id":1,"filename":"inventory.xlsx"},"anomalies_count":2}',
      {
        status: calls.length === 1 ? 403 : 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  };
  try {
    const fakeFile = new File([new Uint8Array([80, 75, 3, 4])], "inventory.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const result = await catalogApi.importWorkbook(fakeFile);
    assert.equal(result.anomalies_count, 2);
    assert.equal(refreshed, 1);
    assert.deepEqual(calls, [
      {
        url: "/api/catalog/import",
        method: "POST",
        csrf: "stale-import",
        isFormData: true,
        hasContentType: false,
      },
      {
        url: "/api/catalog/import",
        method: "POST",
        csrf: "fresh-import",
        isFormData: true,
        hasContentType: false,
      },
    ]);
  } finally {
    global.fetch = originalFetch;
  }
});

test("catalogApi handles non-JSON 502 error responses safely without SyntaxError", async () => {
  let attempts = 0;
  let refreshed = 0;
  const authApi = {
    csrfHeaders: async () => ({ "X-CSRF-Token": "stale" }),
    refreshCsrfHeaders: async () => {
      refreshed++;
      return { "X-CSRF-Token": "fresh" };
    },
  };
  const { catalogApi, CatalogApiError } = loadSource("src/lib/catalog-api.ts", { "@/lib/auth-api": { authApi } });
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
      catalogApi.updateDrive(1, { comments: "test" }),
      (error) => {
        assert.ok(error instanceof CatalogApiError);
        assert.ok(!(error instanceof SyntaxError));
        assert.equal(error.status, 502);
        assert.equal(error.message, "Request failed (502)");
        return true;
      },
    );
    assert.equal(attempts, 2);
    assert.equal(refreshed, 1);
    assert.equal(catalogApi.exportCsvUrl(), "/api/catalog/export.csv");
  } finally {
    global.fetch = originalFetch;
  }
});

test("DrivesShell role gating allows SUPER_ADMIN/ADMIN/ARCHIVE_OPERATOR to edit and keeps EMPLOYEE read-only", () => {
  const overviewData = {
    enabled: true,
    summary: {
      total_capacity_tb: 120,
      total_utilised_tb: 84,
      total_available_tb: 36,
      utilisation_pct: 70,
      media_lab_capacity_tb: 90,
      media_lab_utilised_tb: 64,
      campus_capacity_tb: 30,
      campus_utilised_tb: 20,
      drive_count: 1,
      folder_count: 4,
      ssd_count: 1,
      health_counts: { Good: 1, OK: 0, Critical: 0, Dead: 0, Unknown: 0 },
      nas_migrated_count: 1,
    },
    drives: [
      {
        id: 1,
        sheet_name: "Lacie 01",
        display_name: "Lacie 01",
        category: "Media Lab",
        capacity_gb: 4000,
        utilised_gb: 2800,
        available_gb: 1200,
        utilisation_pct: 70,
        health: "Good",
        format: "ExFAT",
        moved_to_nas: "Yes",
        nas_link: null,
        freefilesync_done: "Yes",
        updated_by: "Archivist",
        updated_date: "2026-01-01",
        drive_footage: "Urban Lens",
        comments: null,
        updated_at: null,
      },
    ],
    anomalies: [],
    projects: [{ slug: "urban-lens", name: "Urban Lens", drive_count: 1, folder_count: 4, total_gb: 2800 }],
    last_import: null,
  };

  const stubs = {
    react: {
      useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
      useEffect: () => {},
      useMemo: (fn) => fn(),
      useRef: (initial) => ({ current: initial }),
    },
    "next/dynamic": { default: () => function DynamicStub() { return null; } },
    "next/image": { default: function ImageStub(props) { return { type: "img", props }; } },
    "next/link": { default: function LinkStub(props) { return { type: "a", props }; } },
    "@tanstack/react-query": {
      useQueryClient: () => ({ invalidateQueries: () => Promise.resolve() }),
      useQuery: ({ queryKey }) => {
        if (queryKey[0] === "catalog-overview") return { data: overviewData, isLoading: false, isError: false, isFetching: false, refetch: () => {} };
        if (queryKey[0] === "catalog-ssds") return { data: { ssds: [] }, isLoading: false, isError: false, isFetching: false, refetch: () => {} };
        return { data: undefined, isLoading: false, isError: false, isFetching: false, refetch: () => {} };
      },
      useMutation: () => ({ mutate: () => {}, isPending: false, variables: undefined }),
    },
    "@/components/archive/archive-section-nav": { ArchiveSectionNav: (props) => ({ type: "nav", props }) },
    "@/components/auth/session-actions": { SessionActions: () => null },
    "@/components/ui/button": { Button: (props) => ({ type: "button", props }) },
    "@/lib/catalog-api": {
      CatalogApiError: class CatalogApiError extends Error {
        constructor(status, message) { super(message); this.status = status; }
      },
      catalogApi: {
        overview: async () => overviewData,
        ssds: async () => ({ ssds: [] }),
        driveDetail: async () => ({ drive: overviewData.drives[0], folders: [], anomalies: [] }),
        importWorkbook: async () => ({}),
        updateDrive: async () => ({}),
        updateFolder: async () => ({}),
        updateSsd: async () => ({}),
        exportCsvUrl: () => "/api/catalog/export.csv",
      },
    },
    "@/lib/faces-api": { facesApi: { status: async () => ({ enabled: false }) } },
  };

  const { DrivesShell, canEditCatalog } = loadSource("src/components/catalog/drives-shell.tsx", stubs);

  for (const role of ["SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR"]) {
    assert.equal(canEditCatalog(role), true, `${role} should have edit permission`);
    const tree = DrivesShell({
      user: { id: "u1", display_name: "Op", email: "op@iihs.ac.in", role, status: "ACTIVE", password_change_required: false },
    });
    const text = collectText(tree);
    assert.match(text, /Import Excel \(\.xlsx\)/, `${role} should see Import Excel button`);
    assert.match(text, /Export CSV/, `${role} should see Export CSV link`);
  }

  for (const role of ["EMPLOYEE", "REVIEWER"]) {
    assert.equal(canEditCatalog(role), false, `${role} should be read-only`);
    const tree = DrivesShell({
      user: { id: "u2", display_name: "Staff", email: "staff@iihs.ac.in", role, status: "ACTIVE", password_change_required: false },
    });
    const text = collectText(tree);
    assert.doesNotMatch(text, /Import Excel \(\.xlsx\)/, `${role} must not see Import Excel button`);
    assert.match(text, /Export CSV/, `${role} should still see Export CSV link`);
    const exportLink = find(tree, (el) => el.type === "a" && el.props?.href === "/api/catalog/export.csv");
    assert.ok(exportLink, `${role} should have Export CSV anchor pointing to /api/catalog/export.csv`);
  }
});

test("drives-shell.tsx adheres strictly to IIHS theme guardrails (zero transition-all, hover:scale, or gradients)", () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), "src/components/catalog/drives-shell.tsx"),
    "utf8",
  );
  assert.doesNotMatch(source, /\btransition-all\b/, "drives-shell.tsx must not use transition-all");
  assert.doesNotMatch(source, /hover:scale/, "drives-shell.tsx must not use hover:scale");
  assert.doesNotMatch(source, /bg-gradient-|linear-gradient|radial-gradient|conic-gradient/, "drives-shell.tsx must not use gradients");
});

test("ArchiveSectionNav includes Inventory link to /drives and marks it active when active='drives' or 'inventory'", () => {
  const { ArchiveSectionNav } = loadSource("src/components/archive/archive-section-nav.tsx", {
    "next/link": { default: function LinkStub(props) { return { type: "a", props }; } },
    "@/components/archive/upload-dialog": { UploadButtonAndDialog: () => null },
  });
  for (const active of ["drives", "inventory"]) {
    const tree = ArchiveSectionNav({ active });
    const drivesLink = find(tree, (el) => el.props?.href === "/drives");
    assert.ok(drivesLink, `expected Inventory link to /drives for active='${active}'`);
    assert.equal(drivesLink.props["aria-current"], "page");
    assert.match(collectText(drivesLink), /Inventory/);
  }
});
