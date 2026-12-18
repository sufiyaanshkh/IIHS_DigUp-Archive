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

function createStatefulHarness() {
  const slots = [];
  let cursor = 0;
  return {
    reset() {
      cursor = 0;
    },
    react: {
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) {
          slots[index] = typeof initial === "function" ? initial() : initial;
        }
        const setter = (value) => {
          slots[index] = typeof value === "function" ? value(slots[index]) : value;
        };
        return [slots[index], setter];
      },
      useEffect() {},
      useMemo(fn) {
        return fn();
      },
      useRef(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = { current: initial };
        return slots[index];
      },
    },
  };
}

test("catalogApi.duplicates() sends GET /api/catalog/duplicates", async () => {
  const calls = [];
  const authApi = {
    csrfHeaders: async () => ({}),
    refreshCsrfHeaders: async () => ({}),
  };
  const { catalogApi } = loadSource("src/lib/catalog-api.ts", { "@/lib/auth-api": { authApi } });
  const payload = {
    summary: {
      duplicate_group_count: 2,
      duplicate_folder_copies: 5,
      reclaimable_gb: 340.5,
      copy_pair_count: 1,
      unverified_copy_pairs: 1,
    },
    folder_duplicates: [],
    drive_copy_pairs: [],
  };
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET" });
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    const res = await catalogApi.duplicates();
    assert.deepEqual(res, payload);
    assert.deepEqual(calls, [{ url: "/api/catalog/duplicates", method: "GET" }]);
  } finally {
    global.fetch = originalFetch;
  }
});

test("mediaStoryboardUrl encodes handles properly on standalone export and archiveApi", () => {
  const { mediaStoryboardUrl, archiveApi } = loadSource("src/lib/archive-api.ts", {
    "@/lib/auth-api": { authApi: {} },
  });
  assert.equal(
    mediaStoryboardUrl("video/2025/clip #1.mp4"),
    "/api/media/video%2F2025%2Fclip%20%231.mp4/storyboard",
  );
  assert.equal(
    archiveApi.mediaStoryboardUrl("handle+abc"),
    "/api/media/handle%2Babc/storyboard",
  );
});

test("VideoScrubThumb loads storyboard lazily on hover, scrubs frames, and falls back gracefully", () => {
  const harness = createStatefulHarness();
  const { VideoScrubThumb, computeStoryboardFrameCount } = loadSource(
    "src/components/archive/video-scrub-thumb.tsx",
    { react: harness.react },
  );

  assert.equal(computeStoryboardFrameCount(960, 90), 6);
  assert.equal(computeStoryboardFrameCount(3200, 90), 12);
  assert.equal(computeStoryboardFrameCount(0, 90), 1);

  const render = (props = {}) => {
    harness.reset();
    return VideoScrubThumb({
      resultId: "vid/01",
      fallbackSrc: "/api/media/vid%2F01/preview?pixels=320",
      alt: "Campus clip",
      ...props,
    });
  };

  // At rest: static img only, ZERO storyboard preload element
  let tree = render();
  assert.equal(tree.props["data-video-scrub"], "idle");
  const staticImg = find(tree, (el) => el.type === "img" && el.props.src === "/api/media/vid%2F01/preview?pixels=320");
  assert.ok(staticImg, "should render fallback static img at rest");
  assert.equal(find(tree, (el) => el.props?.["data-storyboard-preload"]), null, "must not request storyboard before hover");

  // Hovering triggers lazy storyboard preload
  const originalWindow = global.window;
  global.window = { matchMedia: () => ({ matches: false }) };
  try {
    tree.props.onMouseEnter();
    tree = render();
    const preload = find(tree, (el) => el.props?.["data-storyboard-preload"]);
    assert.ok(preload, "should mount hidden storyboard preloader on hover");
    assert.equal(preload.props.src, "/api/media/vid%2F01/storyboard");

    // Once storyboard loads (6 frames: 960x90), scrubbing activates
    preload.props.onLoad({ currentTarget: { naturalWidth: 960, naturalHeight: 90 } });
    tree = render();
    assert.equal(tree.props["data-video-scrub"], "active");

    // Moving cursor to 50% selects frame index 3 (out of 0..5 -> 60% backgroundPosition)
    tree.props.onMouseMove({
      clientX: 150,
      currentTarget: { getBoundingClientRect: () => ({ left: 100, width: 100 }) },
    });
    tree = render();
    const frameLayer = find(tree, (el) => el.props?.["data-storyboard-frame"] != null);
    assert.ok(frameLayer, "should render storyboard frame layer while scrubbing");
    assert.equal(frameLayer.props["data-storyboard-frame"], 3);
    assert.equal(frameLayer.props.style.backgroundSize, "600% 100%");
    assert.equal(frameLayer.props.style.backgroundPosition, "60% 0");
    const progress = find(tree, (el) => el.props?.["data-storyboard-progress"]);
    assert.ok(progress, "should render 2px brick progress bar");
    assert.equal(progress.props.style.width, "50%");

    // Leaving returns cleanly to static thumbnail
    tree.props.onMouseLeave();
    tree = render();
    assert.equal(tree.props["data-video-scrub"], "idle");
    assert.equal(find(tree, (el) => el.props?.["data-storyboard-frame"] != null), null);

    // On storyboard error, gracefully falls back and stops requesting preload
    tree.props.onMouseEnter();
    tree = render();
    find(tree, (el) => el.props?.["data-storyboard-preload"]).props.onError();
    tree = render();
    assert.equal(tree.props["data-video-scrub"], "idle");
    assert.equal(find(tree, (el) => el.props?.["data-storyboard-preload"]), null);
  } finally {
    global.window = originalWindow;
  }
});

test("VideoScrubThumb skips storyboard loading when prefers-reduced-motion is enabled", () => {
  const harness = createStatefulHarness();
  const { VideoScrubThumb } = loadSource("src/components/archive/video-scrub-thumb.tsx", {
    react: harness.react,
  });
  const originalWindow = global.window;
  global.window = { matchMedia: () => ({ matches: true }) };
  try {
    harness.reset();
    let tree = VideoScrubThumb({ resultId: "vid-rm", fallbackSrc: "/p/vid-rm", alt: "Clip" });
    tree.props.onMouseEnter();
    harness.reset();
    tree = VideoScrubThumb({ resultId: "vid-rm", fallbackSrc: "/p/vid-rm", alt: "Clip" });
    assert.equal(find(tree, (el) => el.props?.["data-storyboard-preload"]), null);
    assert.equal(tree.props["data-video-scrub"], "idle");
  } finally {
    global.window = originalWindow;
  }
});

test("ResultsGrid uses VideoScrubThumb for video cards in grid and masonry views but not ledger", () => {
  const dynamicCalls = [];
  const { ResultsGrid } = loadSource("src/components/archive/results-grid.tsx", {
    react: { useState: (initial) => [initial, () => {}] },
    "next/dynamic": {
      default: (loader) => {
        const marker = function DynamicStub(props) { return { type: "dynamic-stub", props }; };
        marker.loaderSource = String(loader);
        dynamicCalls.push(marker);
        return marker;
      },
    },
    "next/image": { default: "img" },
    "next/link": { default: function LinkStub(props) { return { type: "a", props }; } },
  });

  const videoResult = {
    id: "vid-42",
    name: "interview.mp4",
    folder: "Shoots/2025",
    kind: "video",
    score: 2.5,
    preview_url: "/api/media/vid-42/preview",
  };
  const baseProps = {
    results: [videoResult],
    selectedId: "",
    onSelect: () => {},
    onNavigate: () => {},
    query: "interview",
    loading: false,
    error: null,
    showExamples: false,
    onExample: () => {},
  };

  for (const viewMode of ["grid", "masonry"]) {
    const tree = ResultsGrid({ ...baseProps, viewMode });
    const thumbComp = find(tree, (el) => typeof el.type === "function" && el.type.name === "ResultThumbnail");
    assert.ok(thumbComp, `expected ResultThumbnail in ${viewMode}`);
    const rendered = thumbComp.type(thumbComp.props);
    assert.match(rendered.type.loaderSource, /video-scrub-thumb/, `${viewMode} should wrap video in VideoScrubThumb`);
    assert.equal(rendered.props.resultId, "vid-42");
    assert.equal(rendered.props.fallbackSrc, "/api/media/vid-42/preview?pixels=320");
  }

  const ledger = ResultsGrid({ ...baseProps, viewMode: "ledger" });
  const ledgerThumb = find(ledger, (el) => typeof el.type === "function" && el.type.name === "ResultThumbnail");
  const ledgerRendered = ledgerThumb.type(ledgerThumb.props);
  assert.equal(ledgerRendered.type, "img", "ledger compact preview should stay static Image");
});

test("DrivesShell renders Duplicates tab with KPIs, copy-pairs drawer triggers, and expandable duplicate folders", () => {
  const harness = createStatefulHarness();
  const overviewData = {
    enabled: true,
    summary: {
      total_capacity_tb: 80,
      total_utilised_tb: 50,
      total_available_tb: 30,
      utilisation_pct: 62.5,
      media_lab_capacity_tb: 60,
      media_lab_utilised_tb: 40,
      campus_capacity_tb: 20,
      campus_utilised_tb: 10,
      drive_count: 2,
      folder_count: 6,
      ssd_count: 0,
      health_counts: { Good: 1, OK: 1, Critical: 0, Dead: 0, Unknown: 0 },
      nas_migrated_count: 1,
    },
    drives: [
      { id: 10, sheet_name: "Lacie C1", display_name: "Lacie C1", category: "Media Lab", capacity_gb: 4000, utilised_gb: 2500, available_gb: 1500, utilisation_pct: 62.5, health: "Good", format: "ExFAT", moved_to_nas: "Yes", nas_link: null, freefilesync_done: "No", updated_by: "Op", updated_date: "2026-01-01", drive_footage: null, comments: null, updated_at: null },
      { id: 11, sheet_name: "Copy of Lacie C1", display_name: "Copy of Lacie C1", category: "Media Lab", capacity_gb: 4000, utilised_gb: 2400, available_gb: 1600, utilisation_pct: 60, health: "OK", format: "ExFAT", moved_to_nas: "No", nas_link: null, freefilesync_done: "No", updated_by: "Op", updated_date: "2026-01-01", drive_footage: null, comments: null, updated_at: null },
    ],
    anomalies: [],
    projects: [],
    last_import: null,
  };
  const duplicatesData = {
    summary: {
      duplicate_group_count: 2,
      duplicate_folder_copies: 4,
      reclaimable_gb: 520.5,
      copy_pair_count: 1,
      unverified_copy_pairs: 1,
    },
    drive_copy_pairs: [
      {
        primary_drive_id: 10,
        primary_sheet_name: "Lacie C1",
        primary_health: "Good",
        primary_utilised_gb: 2500,
        copy_drive_id: 11,
        copy_sheet_name: "Copy of Lacie C1",
        copy_health: "OK",
        copy_utilised_gb: 2400,
        shared_folder_count: 2,
        shared_gb: 520.5,
        freefilesync_done: "No",
        match_reason: "Name match (Copy of)",
      },
    ],
    folder_duplicates: [
      {
        normalized_name: "small folder",
        display_name: "Small Folder",
        project_slug: null,
        project_name: null,
        drive_count: 2,
        copy_count: 2,
        total_gb: 41,
        reclaimable_gb: 20.5,
        copies: [
          { folder_id: 1, drive_id: 10, sheet_name: "Lacie C1", drive_display_name: "Lacie C1", drive_health: "Good", moved_to_nas: "Yes", folder_name: "Small Folder", effective_size_gb: 20.5, cleanup_status: "Pending", nas_ingest_status: "Ingested" },
          { folder_id: 2, drive_id: 11, sheet_name: "Copy of Lacie C1", drive_display_name: "Copy of Lacie C1", drive_health: "OK", moved_to_nas: "No", folder_name: "Small Folder", effective_size_gb: 20.5, cleanup_status: "Pending", nas_ingest_status: "Pending" },
        ],
      },
      {
        normalized_name: "urban lens 2024",
        display_name: "Urban Lens 2024",
        project_slug: "urban-lens",
        project_name: "Urban Lens",
        drive_count: 2,
        copy_count: 2,
        total_gb: 1000,
        reclaimable_gb: 500,
        copies: [
          { folder_id: 3, drive_id: 10, sheet_name: "Lacie C1", drive_display_name: "Lacie C1", drive_health: "Good", moved_to_nas: "Yes", folder_name: "Urban Lens 2024", effective_size_gb: 500, cleanup_status: "Done", nas_ingest_status: "Ingested" },
          { folder_id: 4, drive_id: 11, sheet_name: "Copy of Lacie C1", drive_display_name: "Copy of Lacie C1", drive_health: "OK", moved_to_nas: "No", folder_name: "Urban Lens 2024", effective_size_gb: 500, cleanup_status: "Pending", nas_ingest_status: "Pending" },
        ],
      },
    ],
  };

  const panelHarness = createStatefulHarness();
  const { DuplicatesPanel } = loadSource("src/components/catalog/duplicates-panel.tsx", {
    react: panelHarness.react,
    "next/link": { default: function LinkStub(props) { return { type: "a", props }; } },
    "@/components/ui/button": { Button: (props) => ({ type: "button", props }) },
    "./drives-table": {
      healthBadgeClass: () => "badge",
      isFreeFileSyncDone: (value) => String(value ?? "").trim().toLowerCase() === "yes",
    },
  });

  const { DrivesShell } = loadSource("src/components/catalog/drives-shell.tsx", {
    react: harness.react,
    "next/dynamic": {
      default: (loader) => {
        const src = String(loader);
        if (src.includes("duplicates-panel")) {
          return function DuplicatesPanelWrapper(props) {
            panelHarness.reset();
            return DuplicatesPanel(props);
          };
        }
        if (src.includes("drive-detail-drawer")) {
          return function DriveDetailDrawer(props) { return { type: "drawer", props }; };
        }
        return function DynamicStub() { return null; };
      },
    },
    "next/image": { default: function ImageStub(props) { return { type: "img", props }; } },
    "next/link": { default: function LinkStub(props) { return { type: "a", props }; } },
    "@tanstack/react-query": {
      useQueryClient: () => ({ invalidateQueries: () => Promise.resolve() }),
      useQuery: ({ queryKey }) => {
        if (queryKey[0] === "catalog-overview") return { data: overviewData, isLoading: false, isError: false, isFetching: false, refetch: () => {} };
        if (queryKey[0] === "catalog-ssds") return { data: { ssds: [] }, isLoading: false, isError: false, isFetching: false, refetch: () => {} };
        if (queryKey[0] === "catalog-duplicates") return { data: duplicatesData, isLoading: false, isError: false, isFetching: false, refetch: () => {} };
        if (queryKey[0] === "catalog-drive-detail") return { data: { drive: overviewData.drives[0], folders: [], anomalies: [] }, isLoading: false, isError: false, isFetching: false, refetch: () => {} };
        return { data: undefined, isLoading: false, isError: false, isFetching: false, refetch: () => {} };
      },
      useMutation: () => ({ mutate: () => {}, isPending: false, variables: undefined }),
    },
    "@/components/archive/archive-section-nav": { ArchiveSectionNav: () => null },
    "@/components/auth/session-actions": { SessionActions: () => null },
    "@/components/ui/button": { Button: (props) => ({ type: "button", props }) },
    "@/lib/catalog-api": {
      CatalogApiError: class CatalogApiError extends Error {
        constructor(status, message) { super(message); this.status = status; }
      },
      catalogApi: {
        overview: async () => overviewData,
        ssds: async () => ({ ssds: [] }),
        duplicates: async () => duplicatesData,
        driveDetail: async () => ({ drive: overviewData.drives[0], folders: [], anomalies: [] }),
        exportCsvUrl: () => "/api/catalog/export.csv",
      },
    },
    "@/lib/faces-api": { facesApi: { status: async () => ({ enabled: false }) } },
  });

  const user = { id: "u1", display_name: "Archivist", email: "a@iihs.ac.in", role: "ADMIN", status: "ACTIVE", password_change_required: false };
  const renderShell = () => {
    harness.reset();
    return DrivesShell({ user });
  };

  let tree = renderShell();
  const dupTab = find(tree, (el) => el.type === "button" && el.props?.role === "tab" && collectText(el).includes("Duplicates"));
  assert.ok(dupTab, "DrivesShell must render Duplicates tab");

  // Switch to Duplicates tab
  dupTab.props.onClick();
  tree = renderShell();

  const panelEl = find(tree, (el) => typeof el.type === "function" && el.type.name === "DuplicatesPanelWrapper");
  assert.ok(panelEl, "should render DuplicatesPanel when duplicates tab is active");
  const panel = panelEl.type(panelEl.props);
  const panelText = collectText(panel);
  assert.match(panelText, /Duplicate Folder Groups/);
  assert.match(panelText, /520\.5 GB/);
  assert.match(panelText, /Drive Copy-Pairs/);
  assert.match(panelText, /FreeFileSync:\s+No/);
  assert.match(panelText, /Lacie C1/);
  assert.match(panelText, /Copy of Lacie C1/);

  // Sorted by reclaimable_gb descending: Urban Lens 2024 (500 GB) comes before Small Folder (20.5 GB)
  assert.ok(
    panelText.indexOf("Urban Lens 2024") < panelText.indexOf("Small Folder"),
    "duplicate groups should be sorted by reclaimable_gb descending",
  );

  // Project badge links to /projects/urban-lens
  const projectLink = find(panel, (el) => el.props?.href === "/projects/urban-lens");
  assert.ok(projectLink, "project badge should link to /projects/urban-lens");

  // Expand Urban Lens 2024 row to inspect copies
  const expandBtn = find(panel, (el) => el.type === "button" && el.props?.["aria-label"] === "Expand copies of Urban Lens 2024");
  assert.ok(expandBtn, "should render expand button for duplicate group");
  expandBtn.props.onClick();
  tree = renderShell();
  const expandedPanelEl = find(tree, (el) => typeof el.type === "function" && el.type.name === "DuplicatesPanelWrapper");
  const expandedPanel = expandedPanelEl.type(expandedPanelEl.props);
  assert.match(collectText(expandedPanel), /Cleanup Status/);

  // Clicking a copy-pair drive button opens the Drive Detail Drawer
  const copyDriveBtn = find(expandedPanel, (el) => el.type === "button" && collectText(el).includes("Copy / Backup Drive"));
  assert.ok(copyDriveBtn, "should render clickable Copy / Backup Drive button");
  copyDriveBtn.props.onClick();
  tree = renderShell();
  const drawer = find(tree, (el) => typeof el.type === "function" && el.type.name === "DriveDetailDrawer");
  assert.ok(drawer, "clicking copy-pair drive should open DriveDetailDrawer");
  assert.equal(drawer.props.driveId, 11);
});

test("Phase D files obey IIHS visual guardrails (zero transition-all, hover:scale, gradients, or hardcoded hex)", () => {
  const files = [
    "src/components/archive/video-scrub-thumb.tsx",
    "src/components/archive/results-grid.tsx",
    "src/components/catalog/drives-shell.tsx",
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(frontendRoot, rel), "utf8");
    assert.doesNotMatch(src, /\btransition-all\b/, `${rel} must not use transition-all`);
    assert.doesNotMatch(src, /\bhover:scale-/, `${rel} must not use hover:scale`);
    assert.doesNotMatch(src, /\bgroup-hover:scale-/, `${rel} must not use group-hover:scale`);
    assert.doesNotMatch(src, /\bbg-gradient-/, `${rel} must not use Tailwind gradients`);
    assert.doesNotMatch(src, /linear-gradient\(|radial-gradient\(/, `${rel} must not use CSS gradients`);
  }
  const scrubSrc = fs.readFileSync(path.join(frontendRoot, "src/components/archive/video-scrub-thumb.tsx"), "utf8");
  assert.doesNotMatch(scrubSrc, /#[0-9a-fA-F]{3,8}\b/, "video-scrub-thumb.tsx must not use hardcoded hex colors");
});
