import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSource } from "./source-loader.mjs";

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function findElement(element, predicate) {
  if (!element || typeof element !== "object") return null;
  if (predicate(element)) return element;
  for (const child of [element.props?.children].flat(Infinity)) {
    const found = findElement(child, predicate);
    if (found) return found;
  }
  return null;
}

function readFrontend(relativePath) {
  return fs.readFileSync(path.join(frontendRoot, relativePath), "utf8");
}

test("Hairline suite exports all 4 isometric illustrations", () => {
  const hairlines = loadSource("src/components/ui/archive-hairline.tsx", {
    "@/lib/utils": { cn: (...parts) => parts.filter(Boolean).join(" ") },
  });
  for (const name of ["ArchiveHairline", "IndexingHairline", "PortraitHairline", "VaultHairline"]) {
    assert.equal(typeof hairlines[name], "function", `Expected ${name} export`);
  }
});

test("editorial error.tsx and not-found.tsx pages exist with VaultHairline and archive links", () => {
  const errorSource = readFrontend("src/app/error.tsx");
  const notFoundSource = readFrontend("src/app/not-found.tsx");
  assert.match(errorSource, /VaultHairline/);
  assert.match(errorSource, /The archive hit an unexpected pause\./);
  assert.match(errorSource, /\/archive/);
  assert.match(notFoundSource, /VaultHairline/);
  assert.match(notFoundSource, /This record could not be found\./);
  assert.match(notFoundSource, /\/archive/);
});

test("SelectionTray returns null at count 0 and enables Compare only for 2-4 items", () => {
  const { SelectionTray } = loadSource("src/components/archive/selection-tray.tsx");
  assert.equal(
    SelectionTray({ count: 0, onCompare: () => {}, onDownload: () => {}, onClear: () => {} }),
    null,
  );

  let compared = 0;
  let downloaded = 0;
  let cleared = 0;
  const one = SelectionTray({
    count: 1,
    onCompare: () => { compared += 1; },
    onDownload: () => { downloaded += 1; },
    onClear: () => { cleared += 1; },
  });
  assert.ok(one);
  const compareAtOne = findElement(one, (el) => el.type === "button" && [el.props?.children].flat().includes("Compare"));
  assert.equal(compareAtOne.props.disabled, true);

  const two = SelectionTray({
    count: 2,
    onCompare: () => { compared += 1; },
    onDownload: () => { downloaded += 1; },
    onClear: () => { cleared += 1; },
  });
  const compareAtTwo = findElement(two, (el) => el.type === "button" && [el.props?.children].flat().includes("Compare"));
  const downloadBtn = findElement(two, (el) => el.type === "button" && [el.props?.children].flat().includes("Download"));
  const clearBtn = findElement(two, (el) => el.type === "button" && [el.props?.children].flat().includes("Clear"));
  assert.equal(compareAtTwo.props.disabled, false);
  compareAtTwo.props.onClick();
  downloadBtn.props.onClick();
  clearBtn.props.onClick();
  assert.deepEqual([compared, downloaded, cleared], [1, 1, 1]);

  const five = SelectionTray({ count: 5, onCompare: () => {}, onDownload: () => {}, onClear: () => {} });
  const compareAtFive = findElement(five, (el) => el.type === "button" && [el.props?.children].flat().includes("Compare"));
  assert.equal(compareAtFive.props.disabled, true);
});

test("flagship overlays, palette, and ToastRail export cleanly and obey visual & URL safety guards", () => {
  const types = loadSource("src/lib/archive-types.ts");
  const lightbox = loadSource("src/components/archive/media-lightbox.tsx", {
    "next/image": { __esModule: true, default: "img" },
    "@tanstack/react-query": { useQuery: () => ({ data: undefined, isPending: false, isError: false }) },
    "@/lib/archive-api": { archiveApi: { mediaStreamUrl: (id) => `/api/media/${id}/stream` } },
    "@/lib/archive-types": types,
  });
  const compare = loadSource("src/components/archive/compare-dialog.tsx", {
    "next/image": { __esModule: true, default: "img" },
    "@tanstack/react-query": { useQueries: () => [] },
    "@/lib/archive-api": { archiveApi: {} },
    "@/lib/archive-types": types,
  });
  const palette = loadSource("src/components/archive/command-palette.tsx", {
    "next/image": { __esModule: true, default: "img" },
  });
  const toastRail = loadSource("src/components/ui/toast-rail.tsx", {
    "@/lib/utils": { cn: (...parts) => parts.filter(Boolean).join(" ") },
  });

  assert.equal(typeof lightbox.MediaLightbox, "function");
  assert.equal(typeof compare.CompareDialog, "function");
  assert.equal(typeof palette.CommandPalette, "function");
  assert.equal(typeof toastRail.ToastRail, "function");
  assert.equal(
    palette.CommandPalette({
      open: false,
      onClose: () => {},
      onSelectQuery: () => {},
      onSelectKind: () => {},
      onNavigate: () => {},
    }),
    null,
  );

  const guardedFiles = [
    "src/components/archive/media-lightbox.tsx",
    "src/components/archive/compare-dialog.tsx",
    "src/components/archive/selection-tray.tsx",
    "src/components/archive/command-palette.tsx",
    "src/components/ui/toast-rail.tsx",
    "src/components/archive/results-grid.tsx",
    "src/components/archive/archive-toolbar.tsx",
    "src/components/archive/preview-pane.tsx",
    "src/components/archive/archive-shell.tsx",
  ];
  for (const rel of guardedFiles) {
    const src = readFrontend(rel);
    assert.doesNotMatch(src, /\btransition-all\b/, `${rel} must not use transition-all`);
    assert.doesNotMatch(src, /\bhover:scale-/, `${rel} must not use hover:scale`);
  }

  const lightboxSource = readFrontend("src/components/archive/media-lightbox.tsx");
  assert.match(lightboxSource, /\/api\/media\/\$\{encodeURIComponent\([^)]+\)\}\/download/);
  const shellSource = readFrontend("src/components/archive/archive-shell.tsx");
  assert.match(shellSource, /\/api\/media\/\$\{encodeURIComponent\([^)]+\)\}\/download/);
});

test("ResultsGrid supports Contact Sheet, Masonry, Ledger view modes, skeletons, multi-select, and lightbox", () => {
  const { ResultsGrid } = loadSource("src/components/archive/results-grid.tsx", {
    "next/link": { __esModule: true, default: "a" },
  });
  const sample = [
    { id: "a1", name: "campus.jpg", folder: "2025/Campus", kind: "image", score: 3.1, reason: "Filename match" },
    { id: "b2", name: "report.pdf", folder: "2025/Reports", kind: "document", score: 2.4, reason: "Text match" },
  ];

  const skeleton = ResultsGrid({
    results: [],
    selectedId: "",
    onSelect: () => {},
    onNavigate: () => {},
    query: "campus",
    loading: true,
    error: null,
    showExamples: false,
    onExample: () => {},
  });
  assert.equal(skeleton.props.role, "status");
  assert.ok(findElement(skeleton, (el) => typeof el.props?.className === "string" && el.props.className.includes("bg-sand-light/70")));

  let toggledId = null;
  let openedLightbox = null;
  const gridTree = ResultsGrid({
    results: sample,
    selectedId: "a1",
    onSelect: () => {},
    onNavigate: () => {},
    query: "campus",
    loading: false,
    error: null,
    showExamples: false,
    onExample: () => {},
    viewMode: "grid",
    selectedIds: new Set(["a1"]),
    onToggleSelect: (id) => { toggledId = id; },
    onOpenLightbox: (item) => { openedLightbox = item.id; },
  });
  assert.equal(gridTree.props["data-view-mode"], "grid");
  const selectWrapper = findElement(gridTree, (el) => typeof el.type === "function" && el.props?.name === "campus.jpg");
  assert.ok(selectWrapper);
  const selectBtn = selectWrapper.type(selectWrapper.props);
  assert.equal(selectBtn.props["aria-label"], "Select campus.jpg");
  assert.equal(selectBtn.props["aria-pressed"], true);
  selectBtn.props.onClick({ stopPropagation: () => {} });
  assert.equal(toggledId, "a1");
  const firstResultBtn = gridTree.props.children[0].props.children[0];
  firstResultBtn.props.onDoubleClick();
  assert.equal(openedLightbox, "a1");

  const masonryTree = ResultsGrid({
    results: sample,
    selectedId: "a1",
    onSelect: () => {},
    onNavigate: () => {},
    query: "campus",
    loading: false,
    error: null,
    showExamples: false,
    onExample: () => {},
    viewMode: "masonry",
  });
  assert.equal(masonryTree.props["data-view-mode"], "masonry");
  assert.match(masonryTree.props.className, /columns-1/);

  const ledgerTree = ResultsGrid({
    results: sample,
    selectedId: "a1",
    onSelect: () => {},
    onNavigate: () => {},
    query: "campus",
    loading: false,
    error: null,
    showExamples: false,
    onExample: () => {},
    viewMode: "ledger",
  });
  assert.equal(ledgerTree.props["data-view-mode"], "ledger");
  assert.ok(findElement(ledgerTree, (el) => el.type === "table"));
});
