import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSource } from "./source-loader.mjs";

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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

test("catalogApi Phase B GET methods call expected URLs and query params", async () => {
  const calls = [];
  const authApi = {
    csrfHeaders: async () => ({}),
    refreshCsrfHeaders: async () => ({}),
  };
  const { catalogApi } = loadSource("src/lib/catalog-api.ts", { "@/lib/auth-api": { authApi } });
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET" });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    await catalogApi.projects();
    await catalogApi.projectDetail("urban lens/2024");
    await catalogApi.offlineSearch({ q: "kengeri", project: "campus", city: "Bengaluru", year: "2024", limit: 8 });
    await catalogApi.savedFilters();

    assert.deepEqual(calls, [
      { url: "/api/catalog/projects", method: "GET" },
      { url: "/api/catalog/projects/urban%20lens%2F2024", method: "GET" },
      { url: "/api/catalog/offline-search?q=kengeri&project=campus&city=Bengaluru&year=2024&limit=8", method: "GET" },
      { url: "/api/catalog/saved-filters", method: "GET" },
    ]);
  } finally {
    global.fetch = originalFetch;
  }
});

test("catalogApi.createSavedFilter refreshes CSRF token and retries once on 403", async () => {
  const calls = [];
  let refreshed = 0;
  const authApi = {
    csrfHeaders: async () => ({ "X-CSRF-Token": "stale-create" }),
    refreshCsrfHeaders: async () => {
      refreshed++;
      return { "X-CSRF-Token": "fresh-create" };
    },
  };
  const { catalogApi } = loadSource("src/lib/catalog-api.ts", { "@/lib/auth-api": { authApi } });
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    calls.push({
      url,
      method: init.method,
      csrf: init.headers["X-CSRF-Token"],
      body: JSON.parse(init.body),
    });
    return new Response(
      calls.length === 1
        ? '{"detail":"Invalid CSRF token"}'
        : '{"filter":{"id":11,"name":"Campus videos","query":"campus","kind":"video","people_ids":[],"project_slug":"","year":"","city":"","created_at":"2026-12-16T00:00:00Z"}}',
      {
        status: calls.length === 1 ? 403 : 201,
        headers: { "Content-Type": "application/json" },
      },
    );
  };
  try {
    const res = await catalogApi.createSavedFilter({ name: "Campus videos", query: "campus", kind: "video" });
    assert.equal(res.filter.id, 11);
    assert.equal(refreshed, 1);
    assert.deepEqual(calls, [
      {
        url: "/api/catalog/saved-filters",
        method: "POST",
        csrf: "stale-create",
        body: { name: "Campus videos", query: "campus", kind: "video" },
      },
      {
        url: "/api/catalog/saved-filters",
        method: "POST",
        csrf: "fresh-create",
        body: { name: "Campus videos", query: "campus", kind: "video" },
      },
    ]);
  } finally {
    global.fetch = originalFetch;
  }
});

test("catalogApi.deleteSavedFilter refreshes CSRF token and retries once on 403", async () => {
  const calls = [];
  let refreshed = 0;
  const authApi = {
    csrfHeaders: async () => ({ "X-CSRF-Token": "stale-delete" }),
    refreshCsrfHeaders: async () => {
      refreshed++;
      return { "X-CSRF-Token": "fresh-delete" };
    },
  };
  const { catalogApi } = loadSource("src/lib/catalog-api.ts", { "@/lib/auth-api": { authApi } });
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    calls.push({ url, method: init.method, csrf: init.headers["X-CSRF-Token"] });
    return new Response(
      calls.length === 1 ? '{"detail":"Invalid CSRF token"}' : '{"deleted":true,"id":42}',
      {
        status: calls.length === 1 ? 403 : 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  };
  try {
    const res = await catalogApi.deleteSavedFilter(42);
    assert.deepEqual(res, { deleted: true, id: 42 });
    assert.equal(refreshed, 1);
    assert.deepEqual(calls, [
      { url: "/api/catalog/saved-filters/42", method: "DELETE", csrf: "stale-delete" },
      { url: "/api/catalog/saved-filters/42", method: "DELETE", csrf: "fresh-delete" },
    ]);
  } finally {
    global.fetch = originalFetch;
  }
});

test("OfflineMatchesStrip returns null on empty matches and renders drive/folder/project links on matches", () => {
  const { OfflineMatchesStrip } = loadSource("src/components/archive/offline-matches-strip.tsx", {
    react: {
      useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    },
    "next/link": { default: function LinkStub(props) { return { type: "a", props }; } },
  });

  assert.equal(OfflineMatchesStrip({ matches: [], total: 0 }), null);

  const tree = OfflineMatchesStrip({
    total: 3,
    matches: [
      {
        folder_id: 10,
        drive_id: 2,
        sheet_name: "Lacie 35",
        drive_display_name: "Lacie 35",
        drive_health: "Good",
        moved_to_nas: "Yes",
        folder_name: "Urban Lens 2024 Raw",
        effective_size_gb: 412.5,
        cleanup_status: "Done",
        nas_ingest_status: "Ingested",
        project_slug: "urban-lens",
        project_name: "Urban Lens",
        parsed_year: "2024",
        parsed_city: "Bengaluru",
        updated_by: "Archivist",
        notes: null,
      },
    ],
  });

  const text = collectText(tree);
  assert.match(text, /Also on offline drives/);
  assert.match(text, /3/);
  assert.match(text, /Lacie 35/);
  assert.match(text, /Urban Lens 2024 Raw/);
  assert.match(text, /412\.5 GB/);
  assert.match(text, /2024/);
  assert.match(text, /Bengaluru/);

  const projectLink = find(tree, (el) => el.props?.href === "/projects/urban-lens");
  assert.ok(projectLink, "expected project link to /projects/urban-lens");
});

test("SavedFiltersBar renders saved presets and triggers apply and delete callbacks", () => {
  const { SavedFiltersBar } = loadSource("src/components/archive/saved-filters-bar.tsx", {
    react: {
      useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    },
  });

  let applied = null;
  let deleted = null;
  const preset = {
    id: 7,
    name: "Urban Lens 2024",
    query: "urban lens",
    kind: "image",
    people_ids: [],
    project_slug: "",
    year: "",
    city: "",
    created_at: "2026-12-16T00:00:00Z",
  };

  const tree = SavedFiltersBar({
    filters: [preset],
    onApply: (item) => { applied = item; },
    onSave: () => {},
    onDelete: (id) => { deleted = id; },
  });

  const applyBtn = find(tree, (el) => el.type === "button" && collectText(el).trim() === "Urban Lens 2024");
  assert.ok(applyBtn, "expected preset apply button");
  applyBtn.props.onClick();
  assert.deepEqual(applied, preset);

  const deleteBtn = find(
    tree,
    (el) => el.type === "button" && el.props?.["aria-label"] === "Delete saved view Urban Lens 2024",
  );
  assert.ok(deleteBtn, "expected preset delete button");
  deleteBtn.props.onClick();
  assert.equal(deleted, 7);

  const saveViewBtn = find(tree, (el) => el.type === "button" && collectText(el).includes("Save view"));
  assert.ok(saveViewBtn, "expected Save view button");
});

test("ArchiveSectionNav unifies Projects under Browse (/all-archive) and marks it active for active='projects' or /projects pathname", () => {
  const { ArchiveSectionNav } = loadSource("src/components/archive/archive-section-nav.tsx", {
    "next/link": { default: function LinkStub(props) { return { type: "a", props }; } },
    "@/components/archive/upload-dialog": { UploadButtonAndDialog: () => null },
  });

  const activeNav = ArchiveSectionNav({ active: "projects" });
  const browseLink = find(activeNav, (el) => el.props?.href === "/all-archive");
  assert.ok(browseLink, "expected Browse link to /all-archive");
  assert.equal(browseLink.props["aria-current"], "page");
  assert.match(collectText(browseLink), /Browse/);

  const pathNav = ArchiveSectionNav({ pathname: "/projects/urban-lens" });
  const pathBrowseLink = find(pathNav, (el) => el.props?.href === "/all-archive");
  assert.ok(pathBrowseLink, "expected Browse link on /projects/* pathname");
  assert.equal(pathBrowseLink.props["aria-current"], "page");
});

test("Phase B components obey IIHS visual guardrails (zero transition-all, hover:scale, or gradients)", () => {
  const files = [
    "src/components/catalog/projects-shell.tsx",
    "src/components/catalog/project-detail-shell.tsx",
    "src/components/archive/offline-matches-strip.tsx",
    "src/components/archive/saved-filters-bar.tsx",
    "src/components/archive/archive-shell.tsx",
    "src/components/archive/results-grid.tsx",
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(frontendRoot, rel), "utf8");
    assert.doesNotMatch(src, /\btransition-all\b/, `${rel} must not use transition-all`);
    assert.doesNotMatch(src, /\bhover:scale-/, `${rel} must not use hover:scale`);
    assert.doesNotMatch(src, /\bbg-gradient-/, `${rel} must not use Tailwind gradients`);
    assert.doesNotMatch(src, /linear-gradient\(|radial-gradient\(/, `${rel} must not use CSS gradients`);
  }
});
