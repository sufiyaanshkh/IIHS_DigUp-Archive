import test from "node:test";
import assert from "node:assert/strict";
import { loadSource } from "./source-loader.mjs";

test("formatFolderSummary matches DigUp Desktop connected folder counts", () => {
  const { formatFolderSummary } = loadSource("src/lib/folder-summary.ts");
  const out = formatFolderSummary(
    { available: true },
    {
      source: "Tunnel Film",
      missing: false,
      unreadable: false,
      files: 113,
      indexed: 112,
      pending: 0,
      failed: 1,
      skipped: 102,
      unfinished: 0,
      kinds: { image: 4, document: 3, video: 106 },
    },
  );
  assert.equal(out.notConnected, false);
  assert.equal(out.headline, "112 of 113 indexed");
  assert.equal(out.detail, "1 couldn't be read · 102 not read");
  assert.deepEqual(
    out.kindCounts.map((k) => [k.kind, k.count]),
    [["image", 4], ["document", 3], ["video", 106]],
  );
});

test("formatFolderSummary shows Kept for when it's back for disconnected folders", () => {
  const { formatFolderSummary } = loadSource("src/lib/folder-summary.ts");
  const out = formatFolderSummary(
    { available: false },
    {
      source: "KTM 9",
      missing: true,
      unreadable: false,
      files: 5,
      indexed: 5,
      pending: 5,
      failed: 0,
      skipped: 0,
      unfinished: 0,
      kinds: { video: 5 },
    },
  );
  assert.equal(out.notConnected, true);
  assert.equal(out.headline, "Kept for when it's back");
  assert.equal(out.detail, "5 waiting");
});
