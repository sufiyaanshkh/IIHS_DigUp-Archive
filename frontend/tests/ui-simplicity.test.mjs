import test from "node:test";
import assert from "node:assert/strict";
import { loadSource } from "./source-loader.mjs";

function find(element, predicate) {
  if (!element || typeof element !== "object") return null;
  if (predicate(element)) return element;
  for (const child of [element.props?.children].flat(Infinity)) {
    const found = find(child, predicate);
    if (found) return found;
  }
  return null;
}

test("clicking an already-selected kind filter toggles back to all", () => {
  const { ResultFilters } = loadSource("src/components/archive/result-filters.tsx", {
    "@/components/ui/button": { Button: (props) => ({ type: "button", props }) },
    "@/lib/archive-types": loadSource("src/lib/archive-types.ts"),
  });
  let nextFilter = null;
  const tree = ResultFilters({
    active: "image",
    counts: { all: 5, image: 3, document: 1, video: 1, audio: 0 },
    limit: 100,
    onChange: (value) => { nextFilter = value; },
  });
  const photosBtn = find(tree, (el) => el.props?.["aria-pressed"] === true);
  assert.ok(photosBtn, "expected active kind button");
  photosBtn.props.onClick();
  assert.equal(nextFilter, "all");
});

test("StatusBar uses plain language and shows build version", () => {
  const { StatusBar } = loadSource("src/components/archive/status-bar.tsx");
  const tree = StatusBar({
    resultCount: 4,
    query: "campus",
    engineReady: true,
    backendUnavailable: false,
    indexedFiles: 120,
    searchError: null,
  });
  const text = JSON.stringify(tree);
  assert.doesNotMatch(text, /DigUp/);
  assert.match(text, /120/);
  assert.match(text, /v0\.1/);
});
