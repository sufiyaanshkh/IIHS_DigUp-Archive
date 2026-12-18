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

test("groupResultStacks pairs RAW+JPEG in same folder, prefers JPG primary, preserves rank order, and leaves singletons untouched", () => {
  const { groupResultStacks, fileExtensionLabel } = loadSource("src/lib/file-stacks.ts");

  const results = [
    { id: "r1", name: "IMG_001.CR3", folder: "Fieldwork/Bengaluru/", kind: "image", preview_url: "/api/media/r1/preview" },
    { id: "r2", name: "solo_notes.pdf", folder: "Fieldwork/Bengaluru", kind: "document", preview_url: null },
    { id: "r3", name: "img_001.jpg", folder: "fieldwork\\bengaluru", kind: "image", preview_url: "/api/media/r3/preview" },
    { id: "r4", name: "clip.xml", folder: "Shoots/2024", kind: "document", preview_url: null },
    { id: "r5", name: "clip.mov", folder: "Shoots/2024", kind: "video", preview_url: null },
    { id: "r6", name: "clip.mp4", folder: "Shoots/2024", kind: "video", preview_url: "/api/media/r6/preview" },
    { id: "r7", name: "IMG_001.CR3", folder: "Fieldwork/Chennai", kind: "image", preview_url: null },
  ];

  const stacks = groupResultStacks(results);
  assert.equal(stacks.length, 4);

  // Rank 0: IMG_001 stack (appeared first via r1), JPG chosen as primary over CR3
  assert.equal(stacks[0].primary.id, "r3");
  assert.deepEqual(stacks[0].members.map((m) => m.id), ["r1", "r3"]);

  // Rank 1: solo_notes.pdf singleton untouched
  assert.equal(stacks[1].primary.id, "r2");
  assert.deepEqual(stacks[1].members.map((m) => m.id), ["r2"]);

  // Rank 2: clip stack prefers MP4 with preview_url over MOV and XML sidecar
  assert.equal(stacks[2].primary.id, "r6");
  assert.deepEqual(stacks[2].members.map((m) => m.id), ["r4", "r5", "r6"]);

  // Rank 3: same filename in a different folder stays isolated
  assert.equal(stacks[3].primary.id, "r7");
  assert.deepEqual(stacks[3].members.map((m) => m.id), ["r7"]);

  assert.equal(fileExtensionLabel("IMG_001.CR3"), "CR3");
  assert.equal(fileExtensionLabel("README"), "FILE");
});

test("groupResultStacks pairs copy-suffixed companions only when extensions differ", () => {
  const { groupResultStacks } = loadSource("src/lib/file-stacks.ts");

  const results = [
    { id: "a1", name: "shot.dng", folder: "Campus/2024", kind: "image", preview_url: null },
    { id: "a2", name: "shot (1).jpeg", folder: "Campus/2024", kind: "image", preview_url: "/p/a2" },
    { id: "b1", name: "frame.jpg", folder: "Campus/2024", kind: "image", preview_url: "/p/b1" },
    { id: "b2", name: "frame_1.jpg", folder: "Campus/2024", kind: "image", preview_url: "/p/b2" },
  ];

  const stacks = groupResultStacks(results);
  assert.equal(stacks.length, 3);
  assert.equal(stacks[0].primary.id, "a2");
  assert.deepEqual(stacks[0].members.map((m) => m.id), ["a1", "a2"]);
  assert.deepEqual(stacks[1].members.map((m) => m.id), ["b1"]);
  assert.deepEqual(stacks[2].members.map((m) => m.id), ["b2"]);
});

test("catalogApi.timeline() and catalogApi.places() call expected URLs and query params", async () => {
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
    await catalogApi.timeline();
    await catalogApi.timeline({ project: "urban-lens", city: "Bengaluru" });
    await catalogApi.places();
    await catalogApi.places({ project: "campus", year: "2024" });

    assert.deepEqual(calls, [
      { url: "/api/catalog/timeline", method: "GET" },
      { url: "/api/catalog/timeline?project=urban-lens&city=Bengaluru", method: "GET" },
      { url: "/api/catalog/places", method: "GET" },
      { url: "/api/catalog/places?project=campus&year=2024", method: "GET" },
    ]);
  } finally {
    global.fetch = originalFetch;
  }
});

test("ArchiveSectionNav unifies Timeline & Places under Browse (/all-archive) and marks it active for active='explore' or /explore pathname", () => {
  const { ArchiveSectionNav } = loadSource("src/components/archive/archive-section-nav.tsx", {
    "next/link": { default: function LinkStub(props) { return { type: "a", props }; } },
    "@/components/archive/upload-dialog": { UploadButtonAndDialog: () => null },
  });

  const activeNav = ArchiveSectionNav({ active: "explore" });
  const browseLink = find(activeNav, (el) => el.props?.href === "/all-archive");
  assert.ok(browseLink, "expected Browse link to /all-archive");
  assert.equal(browseLink.props["aria-current"], "page");
  assert.match(collectText(browseLink), /Browse/);

  const pathNav = ArchiveSectionNav({ pathname: "/explore" });
  const pathBrowseLink = find(pathNav, (el) => el.props?.href === "/all-archive");
  assert.ok(pathBrowseLink, "expected Browse link on /explore pathname");
  assert.equal(pathBrowseLink.props["aria-current"], "page");
});

test("ResultsGrid collapses RAW+JPG into one stacked card only when stackRelated is true", () => {
  const fileStacks = loadSource("src/lib/file-stacks.ts");
  const { ResultsGrid } = loadSource("src/components/archive/results-grid.tsx", {
    "next/dynamic": { default: () => () => null },
    "next/image": { default: "img" },
    "next/link": { default: function LinkStub(props) { return { type: "a", props }; } },
    "@/lib/file-stacks": fileStacks,
  });

  const results = [
    { id: "raw-1", name: "DSC_0100.CR3", folder: "Kengeri/2024", kind: "image", score: 0.9, preview_url: null },
    { id: "jpg-1", name: "DSC_0100.JPG", folder: "Kengeri/2024", kind: "image", score: 0.85, preview_url: "/p/jpg-1" },
  ];

  const baseProps = {
    results,
    selectedId: "jpg-1",
    onSelect: () => {},
    onNavigate: () => {},
    query: "kengeri",
    loading: false,
    error: null,
    showExamples: false,
    onExample: () => {},
  };

  const unstacked = ResultsGrid(baseProps);
  assert.equal(unstacked.props.children.length, 2);

  const stacked = ResultsGrid({ ...baseProps, stackRelated: true });
  assert.equal(stacked.props.children.length, 1);
  assert.match(collectText(stacked), /DSC_0100\.JPG/);
});

test("Phase C components obey IIHS visual guardrails (zero transition-all, hover:scale, gradients, or hex colors)", () => {
  const files = [
    "src/components/catalog/explore-shell.tsx",
    "src/components/archive/results-grid.tsx",
    "src/components/archive/archive-shell.tsx",
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(frontendRoot, rel), "utf8");
    assert.doesNotMatch(src, /\btransition-all\b/, `${rel} must not use transition-all`);
    assert.doesNotMatch(src, /\bhover:scale-/, `${rel} must not use hover:scale`);
    assert.doesNotMatch(src, /\bgroup-hover:scale-/, `${rel} must not use group-hover:scale`);
    assert.doesNotMatch(src, /\bbg-gradient-/, `${rel} must not use Tailwind gradients`);
    assert.doesNotMatch(src, /linear-gradient\(|radial-gradient\(/, `${rel} must not use CSS gradients`);
  }

  const exploreSrc = fs.readFileSync(path.join(frontendRoot, "src/components/catalog/explore-shell.tsx"), "utf8");
  assert.doesNotMatch(exploreSrc, /#[0-9a-fA-F]{3,8}\b/, "explore-shell.tsx must use IIHS tokens, not hardcoded hex colors");
});
