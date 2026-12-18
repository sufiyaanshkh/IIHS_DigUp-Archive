import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSource } from "./source-loader.mjs";

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readFrontend(relativePath) {
  return fs.readFileSync(path.join(frontendRoot, relativePath), "utf8");
}

function findElement(element, predicate) {
  if (!element || typeof element !== "object") return null;
  if (predicate(element)) return element;
  for (const child of [element.props?.children].flat(Infinity)) {
    const found = findElement(child, predicate);
    if (found) return found;
  }
  return null;
}

function findAll(element, predicate, acc = []) {
  if (!element || typeof element !== "object") return acc;
  if (predicate(element)) acc.push(element);
  for (const child of [element.props?.children].flat(Infinity)) {
    findAll(child, predicate, acc);
  }
  return acc;
}

function collectText(element) {
  if (typeof element === "string" || typeof element === "number") return String(element);
  if (!element || typeof element !== "object") return "";
  return [element.props?.children].flat(Infinity).map(collectText).join(" ").replace(/\s+/g, " ").trim();
}

test("ArchiveSectionNav renders the 4 clean pillars (Search, Browse, People, Inventory) and maps legacy active/pathname states", () => {
  const { ArchiveSectionNav } = loadSource("src/components/archive/archive-section-nav.tsx", {
    "next/link": { default: function LinkStub(props) { return { type: "a", props }; } },
    "@/components/archive/upload-dialog": { UploadButtonAndDialog: () => ({ type: "upload-dialog", props: {} }) },
    "@/components/react-bits/ClickSpark": { default: function ClickSparkStub({ children }) { return children; } },
  });

  const navWithFaces = ArchiveSectionNav({ active: "search", facesEnabled: true });
  const links = findAll(navWithFaces, (el) => el.type?.name === "LinkStub");
  assert.deepEqual(
    links.map((link) => ({ href: link.props.href, label: collectText(link) })),
    [
      { href: "/archive", label: "Search" },
      { href: "/all-archive", label: "Browse" },
      { href: "/people", label: "People" },
      { href: "/drives", label: "Inventory" },
    ],
  );
  assert.equal(links[0].props["aria-current"], "page");

  // People hidden when facesEnabled is false and canPeople/canReview are false
  const navNoFaces = ArchiveSectionNav({ active: "search", facesEnabled: false });
  const noFaceLinks = findAll(navNoFaces, (el) => el.type?.name === "LinkStub");
  assert.deepEqual(
    noFaceLinks.map((link) => link.props.href),
    ["/archive", "/all-archive", "/drives"],
  );

  // Browse active for projects, explore, and /projects/* pathnames
  for (const props of [
    { active: "projects" },
    { active: "explore" },
    { active: "all-archive" },
    { pathname: "/projects/urban-mobility" },
    { pathname: "/explore" },
  ]) {
    const tree = ArchiveSectionNav(props);
    const browse = findElement(tree, (el) => el.props?.href === "/all-archive");
    assert.equal(browse?.props["aria-current"], "page", `Expected Browse active for ${JSON.stringify(props)}`);
  }

  // People active for review & /people/review; Inventory active for drives & /drives
  const peopleReviewNav = ArchiveSectionNav({ active: "review", canReviewFaces: true });
  assert.equal(findElement(peopleReviewNav, (el) => el.props?.href === "/people")?.props["aria-current"], "page");

  const inventoryNav = ArchiveSectionNav({ pathname: "/drives/12" });
  assert.equal(findElement(inventoryNav, (el) => el.props?.href === "/drives")?.props["aria-current"], "page");

  // Custom upload trigger works and canUpload=false hides upload
  let uploadClicks = 0;
  const customUploadNav = ArchiveSectionNav({ active: "search", onUploadClick: () => { uploadClicks += 1; } });
  const uploadBtn = findElement(customUploadNav, (el) => el.type === "button" && collectText(el).includes("Upload"));
  assert.ok(uploadBtn);
  uploadBtn.props.onClick();
  assert.equal(uploadClicks, 1);

  const noUploadNav = ArchiveSectionNav({ active: "search", canUpload: false });
  assert.equal(findElement(noUploadNav, (el) => el.type === "button" && collectText(el).includes("Upload")), null);
});

test("AppHeader renders IIHS branding, optional center slot, permission-gated links, and SessionActions", () => {
  const { AppHeader } = loadSource("src/components/layout/app-header.tsx", {
    "next/image": { __esModule: true, default: "img" },
    "next/link": { __esModule: true, default: function LinkStub(props) { return { type: "a", props }; } },
    "@/components/auth/session-actions": { SessionActions: function SessionActions() { return null; } },
  });

  const adminHeader = AppHeader({
    canManageArchive: true,
    canManageUsers: true,
    center: { type: "span", props: { children: "Search Center" } },
  });
  assert.ok(findElement(adminHeader, (el) => el.props?.href === "/archive"));
  assert.ok(findElement(adminHeader, (el) => el.props?.href === "/settings"));
  assert.ok(findElement(adminHeader, (el) => el.props?.href === "/admin"));
  assert.ok(findElement(adminHeader, (el) => el.type?.name === "SessionActions"));
  assert.match(collectText(adminHeader), /Media Archive/);
  assert.match(collectText(adminHeader), /Search Center/);

  const viewerHeader = AppHeader({ canManageArchive: false, canManageUsers: false });
  assert.equal(findElement(viewerHeader, (el) => el.props?.href === "/settings"), null);
  assert.equal(findElement(viewerHeader, (el) => el.props?.href === "/admin"), null);
});

test("archiveApi.search passes project_slug when provided and archiveApi.findSimilar calls /api/media/{handle}/similar", async () => {
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        query: "",
        mode: "hybrid",
        meaning: true,
        strong: 1,
        timings_ms: {},
        warning: null,
        total: 1,
        hits: [],
        source_handle: "h/1",
        source_name: "campus.jpg",
        derived_terms: ["campus", "bengaluru"],
      }),
    };
  };
  try {
    const { archiveApi } = loadSource("src/lib/archive-api.ts", {
      "@/lib/auth-api": { authApi: { csrfHeaders: async () => ({}), refreshCsrfHeaders: async () => ({}) } },
    });

    await archiveApi.search("campus", "hybrid", "archive", null, 50, false, undefined, undefined, "urban-mobility");
    const bodyWithProject = JSON.parse(calls[0].init.body);
    assert.equal(calls[0].url, "/api/search");
    assert.equal(bodyWithProject.project_slug, "urban-mobility");

    await archiveApi.search("campus", "hybrid", "archive", null, 50, false);
    const bodyWithoutProject = JSON.parse(calls[1].init.body);
    assert.equal(Object.hasOwn(bodyWithoutProject, "project_slug"), false);

    const similar = await archiveApi.findSimilar("doc/handle 1", 12, ["image", "video"]);
    assert.equal(calls[2].url, "/api/media/doc%2Fhandle%201/similar?limit=12&kinds=image&kinds=video");
    assert.equal(similar.source_name, "campus.jpg");
    assert.deepEqual(similar.derived_terms, ["campus", "bengaluru"]);
  } finally {
    global.fetch = originalFetch;
  }
});

test("ArchiveFilterBar renders Kind pills, Project selector, People trigger, and Filters & Views popover", () => {
  const types = loadSource("src/lib/archive-types.ts");
  let popoverState = "views";
  const { ArchiveFilterBar } = loadSource("src/components/archive/archive-filter-bar.tsx", {
    react: {
      useState: (initial) => (initial === null ? [popoverState, (v) => { popoverState = v; }] : ["", () => {}]),
      useEffect: () => {},
      useMemo: (fn) => fn(),
      useRef: () => ({ current: null }),
    },
    "next/dynamic": { __esModule: true, default: () => function SavedFiltersStub() { return null; } },
    "@/lib/archive-types": types,
  });

  let selectedKind = null;
  let selectedProject = null;
  let stacked = false;
  const counts = { all: 10, screenshot: 1, image: 5, document: 2, video: 1, audio: 1 };
  const tree = ArchiveFilterBar({
    activeKind: "all",
    counts,
    limit: 100,
    onKindChange: (kind) => { selectedKind = kind; },
    projects: [{ slug: "ufp", name: "Urban Fellows Programme" }],
    projectSlug: "",
    onProjectChange: (slug) => { selectedProject = slug; },
    facesEnabled: true,
    peopleFacets: [{ id: "p1", name: "Asha", count: 4 }],
    includedPeople: [],
    excludedPeople: [],
    peopleMode: "all",
    stackRelated: false,
    onStackRelatedChange: (next) => { stacked = next; },
    savedFilters: [],
    onApplySavedFilter: () => {},
    onSaveFilter: () => {},
    onDeleteSavedFilter: () => {},
  });

  const imagesBtn = findElement(tree, (el) => el.type === "button" && collectText(el).includes("Images"));
  assert.ok(imagesBtn);
  imagesBtn.props.onClick();
  assert.equal(selectedKind, "image");

  const projectSelect = findElement(tree, (el) => el.type === "select" && el.props?.["aria-label"] === "Filter by project");
  assert.ok(projectSelect);
  projectSelect.props.onChange({ target: { value: "ufp" } });
  assert.equal(selectedProject, "ufp");

  const peopleBtn = findElement(tree, (el) => el.type === "button" && collectText(el).includes("People"));
  assert.ok(peopleBtn);

  const stackBtn = findElement(tree, (el) => el.type === "button" && collectText(el).includes("Stack RAW+JPG"));
  assert.ok(stackBtn);
  stackBtn.props.onClick();
  assert.equal(stacked, true);
});

test("useArchiveSelection manages multi-select, lightbox, and compare state cleanly", () => {
  const stateValues = [new Set(["a1"]), 0, false];
  const setters = [];
  const { useArchiveSelection } = loadSource("src/components/archive/use-archive-selection.ts", {
    react: {
      useState: () => {
        const idx = setters.length;
        const setter = (val) => {
          stateValues[idx] = typeof val === "function" ? val(stateValues[idx]) : val;
        };
        setters.push(setter);
        return [stateValues[idx], setter];
      },
      useMemo: (fn) => fn(),
      useCallback: (fn) => fn,
    },
  });

  const results = [
    { id: "a1", name: "first.jpg" },
    { id: "b2", name: "second.jpg" },
  ];
  const selection = useArchiveSelection(results);
  assert.equal(selection.selectedItems.length, 1);
  assert.equal(selection.lightboxResult?.id, "a1");

  selection.toggleSelect("b2");
  assert.equal(stateValues[0].has("b2"), true);
  selection.toggleSelect("a1");
  assert.equal(stateValues[0].has("a1"), false);
  selection.clearSelection();
  assert.equal(stateValues[0].size, 0);

  selection.openLightboxForResult(results[1]);
  assert.equal(stateValues[1], 1);
  selection.closeLightbox();
  assert.equal(stateValues[1], null);

  selection.setCompareOpen(true);
  assert.equal(stateValues[2], true);
});

test("ResultsGrid, PreviewPane, and MediaLightbox expose Find similar actions", () => {
  const types = loadSource("src/lib/archive-types.ts");
  const sample = {
    id: "hit-1",
    name: "campus.jpg",
    folder: "2025/Campus",
    kind: "image",
    engine_kind: "image",
    score: 2.8,
    reason: "Visual match",
    details: "image · 2025 · 1 MB",
    size: 1024,
    modified: 1700000000,
    preview_url: "/api/media/hit-1/preview",
    download_url: "/api/media/hit-1/download",
  };

  let gridSimilar = null;
  const { ResultsGrid } = loadSource("src/components/archive/results-grid.tsx", {
    "next/link": { __esModule: true, default: "a" },
  });
  const grid = ResultsGrid({
    results: [sample],
    selectedId: "hit-1",
    onSelect: () => {},
    onNavigate: () => {},
    onFindSimilar: (item) => { gridSimilar = item.id; },
    query: "campus",
    loading: false,
    error: null,
    showExamples: false,
    onExample: () => {},
  });
  const gridSimilarBtn = findElement(grid, (el) => el.type === "button" && el.props?.["aria-label"] === "Find similar to campus.jpg");
  assert.ok(gridSimilarBtn);
  gridSimilarBtn.props.onClick();
  assert.equal(gridSimilar, "hit-1");

  let previewSimilar = null;
  const { PreviewPane } = loadSource("src/components/archive/preview-pane.tsx", {
    react: {
      useState: (init) => [typeof init === "function" ? init() : init, () => {}],
      useRef: () => ({ current: null }),
    },
    "next/image": { __esModule: true, default: "img" },
    "@/lib/archive-types": types,
    "@/lib/archive-api": { archiveApi: { mediaStreamUrl: (id) => `/api/media/${id}/stream` }, ArchiveApiError: Error },
    "@/components/ui/button": { Button: function Button(props) { return { type: "button", props }; } },
  });
  const preview = PreviewPane({
    result: sample,
    metadataLoading: false,
    metadataError: null,
    imageMetadataLoading: false,
    imageMetadataError: null,
    onFindSimilar: (item) => { previewSimilar = item.id; },
  });
  const previewBtn = findElement(preview, (el) => el.type?.name === "Button" && collectText(el).includes("Find similar"));
  assert.ok(previewBtn);
  previewBtn.props.onClick();
  assert.equal(previewSimilar, "hit-1");

  const lightboxSource = readFrontend("src/components/archive/media-lightbox.tsx");
  assert.match(lightboxSource, /onFindSimilar\?: \(result: SearchResult\) => void/);
  assert.match(lightboxSource, /Find similar/);
});

test("Wave A files wire ArchiveFilterBar, useArchiveSelection, inline Offline toggle, and obey IIHS visual guardrails", () => {
  const shellSource = readFrontend("src/components/archive/archive-shell.tsx");
  assert.match(shellSource, /ArchiveFilterBar/);
  assert.match(shellSource, /useArchiveSelection/);
  assert.match(shellSource, /Similar to:/);
  assert.match(shellSource, /Offline Drives/);
  assert.match(shellSource, /archiveApi\.findSimilar/);
  assert.match(shellSource, /params\.get\("project"\)/);

  const guardedFiles = [
    "src/components/layout/app-header.tsx",
    "src/components/archive/archive-section-nav.tsx",
    "src/components/archive/archive-filter-bar.tsx",
    "src/components/archive/use-archive-selection.ts",
    "src/components/archive/archive-shell.tsx",
    "src/components/archive/results-grid.tsx",
    "src/components/archive/preview-pane.tsx",
    "src/components/archive/media-lightbox.tsx",
  ];
  for (const rel of guardedFiles) {
    const src = readFrontend(rel);
    assert.doesNotMatch(src, /\btransition-all\b/, `${rel} must not use transition-all`);
    assert.doesNotMatch(src, /\bhover:scale-/, `${rel} must not use hover:scale`);
    assert.doesNotMatch(src, /bg-gradient-|linear-gradient|radial-gradient|conic-gradient/, `${rel} must not use gradients`);
  }
});
