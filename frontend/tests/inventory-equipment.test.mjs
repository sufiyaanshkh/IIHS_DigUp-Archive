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

function findAll(node, predicate, out = []) {
  if (!node || typeof node !== "object") return out;
  if (predicate(node)) out.push(node);
  for (const child of [node.props?.children].flat(Infinity)) {
    findAll(child, predicate, out);
  }
  return out;
}

test("equipmentApi.list builds query params and exportCsvUrl matches endpoint", async () => {
  const calls = [];
  const authApi = {
    csrfHeaders: async () => ({}),
    refreshCsrfHeaders: async () => ({}),
  };
  const { equipmentApi } = loadSource("src/lib/equipment-api.ts", { "@/lib/auth-api": { authApi } });
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET" });
    return new Response(JSON.stringify({ items: [], summary: {}, locations: [], categories: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    await equipmentApi.list({
      q: "sony",
      location: "Bangalore ML",
      category: "Camera",
      status: "Needs Servicing",
      stale_only: true,
      include_dead: true,
    });
    assert.deepEqual(calls, [
      {
        url: "/api/catalog/equipment?q=sony&location=Bangalore+ML&category=Camera&status=Needs+Servicing&stale_only=true&include_dead=true",
        method: "GET",
      },
    ]);
    assert.equal(equipmentApi.exportCsvUrl(), "/api/catalog/equipment/export.csv");
    assert.equal(
      equipmentApi.exportCsvUrl({ location: "Delhi", include_dead: false }),
      "/api/catalog/equipment/export.csv?location=Delhi&include_dead=false",
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test("equipmentApi.update, verifyToday, and importWorkbook refresh CSRF and retry once on 403", async () => {
  const calls = [];
  let refreshed = 0;
  const authApi = {
    csrfHeaders: async () => ({ "X-CSRF-Token": "stale-eq" }),
    refreshCsrfHeaders: async () => {
      refreshed++;
      return { "X-CSRF-Token": `fresh-eq-${refreshed}` };
    },
  };
  const { equipmentApi } = loadSource("src/lib/equipment-api.ts", { "@/lib/auth-api": { authApi } });
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    const attemptForUrl = calls.filter((c) => c.url === url).length + 1;
    calls.push({
      url,
      method: init.method,
      csrf: init.headers["X-CSRF-Token"],
      isFormData: init.body instanceof FormData,
    });
    return new Response(
      attemptForUrl === 1
        ? '{"detail":"Invalid CSRF token"}'
        : url.includes("import-equipment")
          ? '{"import":{"filename":"equip.xlsx","item_count":12}}'
          : '{"item":{"id":9,"status":"Working"}}',
      { status: attemptForUrl === 1 ? 403 : 200, headers: { "Content-Type": "application/json" } },
    );
  };
  try {
    const updated = await equipmentApi.update(9, { status: "Working", physical_location: "Cupboard 2" });
    assert.equal(updated.item.id, 9);

    const verified = await equipmentApi.verifyToday(9);
    assert.equal(verified.item.id, 9);

    const fakeFile = new File([new Uint8Array([80, 75, 3, 4])], "equip.xlsx");
    const imported = await equipmentApi.importWorkbook(fakeFile);
    assert.equal(imported.import.item_count, 12);

    assert.equal(refreshed, 3);
    assert.deepEqual(
      calls.map((c) => [c.url, c.method, c.csrf, c.isFormData]),
      [
        ["/api/catalog/equipment/9", "PATCH", "stale-eq", false],
        ["/api/catalog/equipment/9", "PATCH", "fresh-eq-1", false],
        ["/api/catalog/equipment/9/verify", "POST", "stale-eq", false],
        ["/api/catalog/equipment/9/verify", "POST", "fresh-eq-2", false],
        ["/api/catalog/import-equipment", "POST", "stale-eq", true],
        ["/api/catalog/import-equipment", "POST", "fresh-eq-3", true],
      ],
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test("DrivesShell renders 4 clean tabs: Drives, Field SSDs, Equipment, Duplicates", () => {
  const overviewData = {
    enabled: true,
    summary: {
      total_capacity_tb: 50,
      total_utilised_tb: 30,
      total_available_tb: 20,
      utilisation_pct: 60,
      media_lab_capacity_tb: 40,
      media_lab_utilised_tb: 25,
      campus_capacity_tb: 10,
      campus_utilised_tb: 5,
      drive_count: 1,
      folder_count: 2,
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
        utilised_gb: 2000,
        available_gb: 2000,
        utilisation_pct: 50,
        health: "Good",
        format: "ExFAT",
        moved_to_nas: "Yes",
        nas_link: null,
        freefilesync_done: "Yes",
        updated_by: "Op",
        updated_date: "2026-01-01",
        drive_footage: "Test",
        comments: null,
        updated_at: null,
      },
    ],
    anomalies: [],
    projects: [],
    last_import: null,
  };

  const { DrivesShell, canEditCatalog } = loadSource("src/components/catalog/drives-shell.tsx", {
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
      CatalogApiError: class CatalogApiError extends Error {},
      catalogApi: {
        overview: async () => overviewData,
        ssds: async () => ({ ssds: [] }),
        duplicates: async () => ({ summary: { duplicate_group_count: 0 }, folder_duplicates: [], drive_copy_pairs: [] }),
        driveDetail: async () => ({ drive: overviewData.drives[0], folders: [], anomalies: [] }),
        importWorkbook: async () => ({}),
        updateDrive: async () => ({}),
        updateFolder: async () => ({}),
        updateSsd: async () => ({}),
        exportCsvUrl: () => "/api/catalog/export.csv",
      },
    },
    "@/lib/faces-api": { facesApi: { status: async () => ({ enabled: false }) } },
  });

  assert.equal(canEditCatalog("ADMIN"), true);
  assert.equal(canEditCatalog("EMPLOYEE"), false);

  const tree = DrivesShell({
    user: { id: "u1", display_name: "Op", email: "op@iihs.ac.in", role: "ADMIN", status: "ACTIVE", password_change_required: false },
  });

  const tabs = findAll(tree, (el) => el.props?.role === "tab");
  const tabLabels = tabs.map((t) => collectText(t).trim());
  assert.equal(tabs.length, 4, "DrivesShell must have exactly 4 tabs");
  assert.match(tabLabels[0], /^Drives/);
  assert.match(tabLabels[1], /^Field SSDs/);
  assert.match(tabLabels[2], /^Equipment/);
  assert.match(tabLabels[3], /^Duplicates/);
});

test("DrivesTable supports 1-click Health, NAS, FreeFileSync, Anomalies only toggle, and equipment metadata", () => {
  const updates = [];
  let anomalyToggled = 0;

  const { DrivesTable } = loadSource("src/components/catalog/drives-table.tsx", {
    react: {
      useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
      useMemo: (fn) => fn(),
    },
  });

  const drive = {
    id: 4,
    sheet_name: "Lacie 04",
    display_name: "Lacie 04",
    category: "Media Lab",
    capacity_gb: 4000,
    utilised_gb: 2000,
    available_gb: 2000,
    utilisation_pct: 50,
    health: "Good",
    format: "ExFAT",
    moved_to_nas: "No",
    nas_link: null,
    freefilesync_done: "No",
    updated_by: "Op",
    updated_date: "2026-01-01",
    drive_footage: "Kengeri",
    comments: null,
    updated_at: null,
    equipment_location: "Back cupboard 2",
    equipment_serial: "SN-9981",
  };

  const tree = DrivesTable({
    drives: [drive],
    anomalies: [{ drive_id: 4, sheet_name: "Lacie 04", severity: "warning", code: "near_full", message: "Check" }],
    canEdit: true,
    selectedDriveId: null,
    savingDriveId: null,
    anomaliesOnly: false,
    onToggleAnomaliesOnly: () => { anomalyToggled++; },
    onSelectDrive: () => {},
    onUpdateDrive: (driveId, patch) => { updates.push({ driveId, patch }); },
  });

  const text = collectText(tree);
  assert.match(text, /Back cupboard 2/);
  assert.match(text, /S\/N\s+SN-9981/);

  const anomalyBtn = find(tree, (el) => el.type === "button" && collectText(el).includes("Anomalies only"));
  assert.ok(anomalyBtn, "expected inline Anomalies only filter pill");
  anomalyBtn.props.onClick();
  assert.equal(anomalyToggled, 1);

  const healthBtn = find(tree, (el) => el.type === "button" && el.props?.["aria-label"]?.includes("Cycle health"));
  assert.ok(healthBtn, "expected 1-click Health pill button");
  healthBtn.props.onClick({ stopPropagation: () => {} });

  const nasBtn = find(tree, (el) => el.type === "button" && el.props?.["aria-label"]?.includes("Toggle NAS"));
  assert.ok(nasBtn, "expected 1-click NAS pill button");
  nasBtn.props.onClick({ stopPropagation: () => {} });

  const ffsBtn = find(tree, (el) => el.type === "button" && el.props?.["aria-label"]?.includes("Toggle FreeFileSync"));
  assert.ok(ffsBtn, "expected 1-click FreeFileSync pill button");
  ffsBtn.props.onClick({ stopPropagation: () => {} });

  assert.deepEqual(updates, [
    { driveId: 4, patch: { health: "OK" } },
    { driveId: 4, patch: { moved_to_nas: "Yes" } },
    { driveId: 4, patch: { freefilesync_done: "Yes" } },
  ]);
});

test("SsdsTable supports 1-click FREE <-> IN USE <-> MAINTENANCE cycle, Return, and equipment location", () => {
  const saves = [];
  const { SsdsTable } = loadSource("src/components/catalog/ssds-table.tsx", {
    react: {
      useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
      useMemo: (fn) => fn(),
    },
    "@/components/ui/button": { Button: (props) => ({ type: "button", props }) },
  });

  const tree = SsdsTable({
    ssds: [
      {
        id: 12,
        item_id: "SSD-02",
        item_name: "Samsung T7 2TB",
        size_label: "2 TB",
        assigned_to: "Asha",
        status: "IN USE",
        backup_on_hdd: "Yes",
        notes: "Field shoot",
        available_storage: "900 GB",
        updated_at: null,
        equipment_location: "White credenza 4",
        equipment_serial: "S7-441",
      },
    ],
    loading: false,
    canEdit: true,
    savingSsdId: null,
    onSave: (ssdId, patch) => { saves.push({ ssdId, patch }); },
  });

  const text = collectText(tree);
  assert.match(text, /White credenza 4/);
  assert.match(text, /S\/N\s+S7-441/);

  const statusBtn = find(tree, (el) => el.type === "button" && el.props?.["aria-label"]?.includes("Cycle status"));
  assert.ok(statusBtn, "expected 1-click SSD status pill");
  statusBtn.props.onClick();

  const returnBtn = find(tree, (el) => el.type === "button" && collectText(el).includes("Return"));
  assert.ok(returnBtn, "expected 1-click Return button for IN USE SSD");
  returnBtn.props.onClick();

  assert.deepEqual(saves, [
    { ssdId: 12, patch: { status: "MAINTENANCE" } },
    { ssdId: 12, patch: { status: "FREE", assigned_to: null } },
  ]);
});

test("EquipmentPanel wires KPI summary, Verify Today, 1-click Status, Import Excel, and Export CSV", () => {
  const verifyCalls = [];
  const updateCalls = [];

  const mockResponse = {
    items: [
      {
        id: 21,
        sheet_name: "Bangalore ML",
        location_group: "Bangalore ML",
        category: "Camera",
        item_name: "Sony FX3",
        usage_freq: "High",
        quantity: 1,
        serial_number: "FX3-101",
        warranty_expiry: "",
        dimensions: "",
        status: "Good",
        issue: "",
        physical_location: "Back cupboard 2",
        last_verified_date: "2025-01-10",
        assigned_to: "Ravi",
        verified_by: "op@iihs.ac.in",
        doc_link: "",
        po_number: "",
        invoice_number: "",
        comments: "",
        is_dead_asset: false,
        is_stale_verification: true,
        linked_drive_id: null,
        linked_ssd_id: null,
        updated_at: null,
      },
    ],
    summary: {
      total: 10,
      good: 7,
      needs_servicing: 1,
      missing: 1,
      dead: 1,
      stale_verification: 3,
      linked_storage: 2,
    },
    locations: ["Bangalore ML", "Kengeri Campus"],
    categories: ["Camera", "Storage"],
  };

  let mutationIndex = 0;
  const { EquipmentPanel } = loadSource("src/components/catalog/equipment-panel.tsx", {
    react: {
      useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
      useRef: (initial) => ({ current: initial }),
    },
    "@tanstack/react-query": {
      useQueryClient: () => ({ invalidateQueries: () => Promise.resolve() }),
      useQuery: () => ({ data: mockResponse, isLoading: false, isError: false, refetch: () => {} }),
      useMutation: ({ mutationFn }) => {
        const idx = mutationIndex++;
        return {
          mutate: (arg) => {
            if (idx === 1) updateCalls.push(arg);
            if (idx === 2) verifyCalls.push(arg);
            void mutationFn;
          },
          isPending: false,
          variables: undefined,
        };
      },
    },
    "@/components/ui/button": { Button: (props) => ({ type: "button", props }) },
    "@/lib/equipment-api": {
      equipmentApi: {
        list: async () => mockResponse,
        importWorkbook: async () => ({}),
        update: async () => ({}),
        verifyToday: async () => ({}),
        exportCsvUrl: () => "/api/catalog/equipment/export.csv",
      },
    },
  });

  const tree = EquipmentPanel({ canEdit: true });
  const text = collectText(tree);
  assert.match(text, /Import Equipment Excel \(\.xlsx\)/);
  assert.match(text, /Export CSV/);
  assert.match(text, /Sony FX3/);
  assert.match(text, /Back cupboard 2/);
  assert.match(text, /Verify Today/);

  const exportLink = find(tree, (el) => el.type === "a" && el.props?.href === "/api/catalog/equipment/export.csv");
  assert.ok(exportLink, "expected Export CSV link");

  const statusBtn = find(tree, (el) => el.type === "button" && el.props?.["aria-label"]?.includes("Cycle status"));
  assert.ok(statusBtn, "expected 1-click equipment status pill");
  statusBtn.props.onClick();

  const verifyBtn = find(tree, (el) => el.type === "button" && el.props?.["aria-label"]?.includes("Verify Sony FX3 today"));
  assert.ok(verifyBtn, "expected 1-click Verify Today button");
  verifyBtn.props.onClick();

  assert.deepEqual(updateCalls, [{ id: 21, patch: { status: "Working" } }]);
  assert.deepEqual(verifyCalls, [21]);
});

test("Wave C components adhere strictly to IIHS visual guardrails (zero transition-all, hover:scale, or gradients)", () => {
  const files = [
    "src/components/catalog/drives-shell.tsx",
    "src/components/catalog/drives-table.tsx",
    "src/components/catalog/drive-detail-drawer.tsx",
    "src/components/catalog/ssds-table.tsx",
    "src/components/catalog/duplicates-panel.tsx",
    "src/components/catalog/equipment-panel.tsx",
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(frontendRoot, rel), "utf8");
    assert.doesNotMatch(src, /\btransition-all\b/, `${rel} must not use transition-all`);
    assert.doesNotMatch(src, /\bhover:scale-/, `${rel} must not use hover:scale`);
    assert.doesNotMatch(src, /\bbg-gradient-|linear-gradient\(|radial-gradient\(|conic-gradient\(/, `${rel} must not use gradients`);
  }
});
