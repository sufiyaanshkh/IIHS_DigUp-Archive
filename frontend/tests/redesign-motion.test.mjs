import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_ROOT = path.resolve(__dirname, "..");

const IIHS_PALETTE = [
  "#8c2914",
  "#e9e6d3",
  "#d8d5c4",
  "#f2efde",
  "#222222",
  "#a7a7a7",
  "#ffffff",
];

const REACT_BITS_FILES = [
  "AnimatedContent.tsx",
  "ClickSpark.tsx",
  "SplitText.tsx",
];

const REDESIGNED_COMPONENTS = [
  "src/components/catalog/drives-shell.tsx",
  "src/components/catalog/drives-table.tsx",
  "src/components/catalog/drive-detail-drawer.tsx",
  "src/components/catalog/equipment-panel.tsx",
];

test("DESIGN.md exists and declares the exact IIHS palette", () => {
  const designPath = path.join(FRONTEND_ROOT, "DESIGN.md");
  assert.ok(fs.existsSync(designPath), "frontend/DESIGN.md must exist");
  const content = fs.readFileSync(designPath, "utf8").toLowerCase();
  for (const hex of IIHS_PALETTE) {
    assert.ok(
      content.includes(hex),
      `frontend/DESIGN.md must declare IIHS palette colour ${hex}`,
    );
  }
});

test("React Bits primitives exist and start with 'use client'", () => {
  for (const filename of REACT_BITS_FILES) {
    const filePath = path.join(
      FRONTEND_ROOT,
      "src",
      "components",
      "react-bits",
      filename,
    );
    assert.ok(fs.existsSync(filePath), `${filename} must exist in src/components/react-bits/`);
    const content = fs.readFileSync(filePath, "utf8").trimStart();
    assert.ok(
      content.startsWith("'use client'") || content.startsWith('"use client"'),
      `${filename} must start with 'use client'`,
    );
  }
});

test("globals.css defines IIHS motion classes and reduced-motion media query", () => {
  const cssPath = path.join(FRONTEND_ROOT, "src", "app", "globals.css");
  assert.ok(fs.existsSync(cssPath), "src/app/globals.css must exist");
  const css = fs.readFileSync(cssPath, "utf8");
  for (const token of [
    ".iihs-card",
    ".iihs-panel-enter",
    ".iihs-drawer-enter",
    ".iihs-kpi-card",
    "@media (prefers-reduced-motion: reduce)",
  ]) {
    assert.ok(css.includes(token), `globals.css must define ${token}`);
  }
});

test("redesigned inventory components have zero transition-all, hover:scale, or bg-gradient-", () => {
  const forbidden = ["transition-all", "hover:scale", "bg-gradient-"];
  for (const relPath of REDESIGNED_COMPONENTS) {
    const fullPath = path.join(FRONTEND_ROOT, relPath);
    assert.ok(fs.existsSync(fullPath), `${relPath} must exist`);
    const source = fs.readFileSync(fullPath, "utf8");
    for (const pattern of forbidden) {
      assert.ok(
        !source.includes(pattern),
        `${relPath} must not contain forbidden class "${pattern}"`,
      );
    }
  }
});
