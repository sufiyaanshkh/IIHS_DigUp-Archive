import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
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

function findAll(element, predicate, out = []) {
  if (!element || typeof element !== "object") return out;
  if (predicate(element)) out.push(element);
  for (const child of [element.props?.children].flat(Infinity)) {
    findAll(child, predicate, out);
  }
  return out;
}

test("AllArchiveShell gates People/Review tabs on facesApi.status().enabled, keys PreviewPane, and syncs Back/Forward URL changes", () => {
  const states = [];
  let stateIndex = 0;
  let searchParams = new URLSearchParams("source=src-1&folder=events");
  let facesEnabled = false;
  let capturedNavProps = null;
  const capturedQueries = [];

  const { AllArchiveShell } = loadSource("src/components/archive/all-archive-shell.tsx", {
    react: {
      useState: (initial) => {
        const index = stateIndex++;
        if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
        return [states[index], (update) => { states[index] = typeof update === "function" ? update(states[index]) : update; }];
      },
      useEffect: () => {},
      useMemo: (factory) => factory(),
    },
    "next/image": { __esModule: true, default: "img" },
    "next/link": { __esModule: true, default: "a" },
    "next/navigation": {
      useRouter: () => ({ push: () => {}, replace: () => {} }),
      useSearchParams: () => searchParams,
    },
    "@tanstack/react-query": {
      useQuery: (options) => {
        capturedQueries.push(options.queryKey);
        const key = options.queryKey[0];
        if (key === "face-search-status") {
          return { data: { enabled: facesEnabled }, isLoading: false, isError: false, isSuccess: true };
        }
        if (key === "all-archive-sources") {
          return {
            data: { sources: [{ id: "src-1", name: "Main", available: true, location: "Main" }] },
            isLoading: false,
            isError: false,
            isSuccess: true,
            isFetching: false,
            refetch: () => {},
          };
        }
        if (key === "all-archive") {
          return {
            data: {
              total: 1,
              limit: 50,
              breadcrumbs: [{ name: "Main", relative_path: "." }],
              folders: [],
              items: [
                {
                  id: "item-42",
                  name: "photo.jpg",
                  folder: "events",
                  kind: "image",
                  engine_kind: "image",
                  processing_state: "done",
                  size: 1024,
                  modified: 1700000000,
                  preview_url: "/api/media/item-42/preview",
                  download_url: "/api/media/item-42/download",
                },
              ],
            },
            isLoading: false,
            isError: false,
            isSuccess: true,
            isFetching: false,
            refetch: () => {},
          };
        }
        return { data: undefined, isLoading: false, isError: false, error: null };
      },
    },
    "@/lib/archive-api": { archiveApi: {}, ArchiveApiError: class ArchiveApiError extends Error {} },
    "@/lib/faces-api": { facesApi: { status: async () => ({ enabled: facesEnabled }) } },
    "@/lib/archive-types": {
      formatBytes: String,
      toArchiveResult: (item) => ({ ...item, details: "", reason: "" }),
    },
    "@/components/archive/archive-section-nav": {
      ArchiveSectionNav: (props) => {
        capturedNavProps = props;
        return null;
      },
    },
    "@/components/archive/preview-pane": { PreviewPane: () => null },
    "@/components/auth/session-actions": { SessionActions: () => null },
    "@/components/catalog/explore-shell": { ExploreShell: () => null },
    "@/components/catalog/projects-shell": { ProjectsShell: () => null },
    "@/components/ui/button": { Button: () => null },
  });

  const adminUser = {
    id: "u1",
    display_name: "Admin",
    email: "admin@iihs.ac.in",
    role: "ADMIN",
    status: "ACTIVE",
    password_change_required: false,
  };

  const render = (initialSourceId = "src-1", initialFolder = "events") => {
    stateIndex = 0;
    capturedQueries.length = 0;
    const tree = AllArchiveShell({ user: adminUser, initialSourceId, initialFolder });
    const navEl = find(tree, (node) => typeof node.type === "function" && node.type.name === "ArchiveSectionNav");
    if (navEl) navEl.type(navEl.props);
    return tree;
  };

  // 1. Rule 9: faces disabled -> canPeople & canReview are false even for ADMIN
  let tree = render("src-1", "events");
  assert.equal(capturedNavProps.canPeople, false);
  assert.equal(capturedNavProps.canReview, false);

  // 2. Faces enabled -> canPeople & canReview are true
  facesEnabled = true;
  tree = render("src-1", "events");
  assert.equal(capturedNavProps.canPeople, true);
  assert.equal(capturedNavProps.canReview, true);

  // 3. Selecting an item renders <PreviewPane key="item-42" ...>
  const cardBtn = find(tree, (node) => typeof node.type === "function" && node.type.name === "ArchiveGridCard");
  assert.ok(cardBtn, "expected ArchiveGridCard");
  cardBtn.props.onClick();
  tree = render("src-1", "events");
  const previewEl = find(tree, (node) => typeof node.type === "function" && node.type.name === "PreviewPane");
  assert.ok(previewEl, "expected PreviewPane to render");
  assert.equal(previewEl.key, "item-42");

  // 4. Browser Back/Forward updates URL searchParams -> synced state updates query params
  searchParams = new URLSearchParams("source=src-2&folder=archive/2025");
  render("src-2", "archive/2025");
  render("src-2", "archive/2025");
  const listingQuery = capturedQueries.find((q) => q[0] === "all-archive");
  assert.ok(listingQuery, "expected all-archive query");
  assert.match(listingQuery[1], /source_id=src-2/);
  assert.match(listingQuery[1], /folder=archive%2F2025/);
});

test("PersonGalleryShell passes key={selected.id} to PreviewPane and wires mediaMetadata and imageMetadata queries", () => {
  const states = [];
  let stateIndex = 0;
  const seenQueryKeys = [];

  const { PersonGalleryShell } = loadSource("src/components/archive/person-gallery-shell.tsx", {
    react: {
      useState: (initial) => {
        const index = stateIndex++;
        if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
        return [states[index], (update) => { states[index] = typeof update === "function" ? update(states[index]) : update; }];
      },
      useMemo: (factory) => factory(),
    },
    "next/link": { __esModule: true, default: "a" },
    "@tanstack/react-query": {
      useQueryClient: () => ({ invalidateQueries: () => {} }),
      useMutation: () => ({ mutate: () => {}, error: null }),
      useQuery: (options) => {
        seenQueryKeys.push({ key: options.queryKey, enabled: options.enabled });
        if (options.queryKey[0] === "face-search-people") {
          return { data: [{ id: "p-1", display_name: "Asha" }], isLoading: false, isError: false };
        }
        if (options.queryKey[0] === "person-gallery") {
          return {
            data: {
              total: 1,
              hits: [{ id: "hit-7", name: "campus.jpg", kind: "image", folder: "Events" }],
            },
            isLoading: false,
            isFetching: false,
            isError: false,
          };
        }
        if (options.queryKey[0] === "archive-media") {
          return {
            data: { current_size: 2048, source_relative_path: "Events/campus.jpg" },
            isLoading: false,
            error: null,
          };
        }
        if (options.queryKey[0] === "archive-image-metadata") {
          return {
            data: { dimensions: "4000 × 3000", camera: "Nikon Z6" },
            isLoading: false,
            error: null,
          };
        }
        return { data: undefined, isLoading: false, error: null };
      },
    },
    "@/components/archive/preview-pane": { PreviewPane: () => null },
    "@/components/archive/results-grid": { ResultsGrid: () => null },
    "@/components/ui/button": { Button: () => null },
    "@/lib/archive-api": { archiveApi: { mediaMetadata: async () => ({}), imageMetadata: async () => ({}) } },
    "@/lib/faces-api": { facesApi: { searchPeople: async () => [] } },
    "@/lib/archive-types": { toArchiveResult: (hit) => ({ ...hit, details: "", reason: "" }) },
  });

  const user = {
    id: "u1",
    display_name: "Reviewer",
    email: "rev@iihs.ac.in",
    role: "REVIEWER",
    status: "ACTIVE",
    password_change_required: false,
  };

  const render = () => {
    stateIndex = 0;
    seenQueryKeys.length = 0;
    return PersonGalleryShell({ user, personId: "p-1" });
  };

  let tree = render();
  const grid = find(tree, (node) => typeof node.type === "function" && node.type.name === "ResultsGrid");
  assert.ok(grid, "expected ResultsGrid");
  grid.props.onSelect({ id: "hit-7" });

  tree = render();
  const preview = find(tree, (node) => typeof node.type === "function" && node.type.name === "PreviewPane");
  assert.ok(preview, "expected PreviewPane");
  assert.equal(preview.key, "hit-7");
  assert.equal(preview.props.metadata?.current_size, 2048);
  assert.equal(preview.props.imageMetadata?.camera, "Nikon Z6");

  const mediaQuery = seenQueryKeys.find((q) => q.key[0] === "archive-media");
  const imgQuery = seenQueryKeys.find((q) => q.key[0] === "archive-image-metadata");
  assert.deepEqual(mediaQuery, { key: ["archive-media", "hit-7"], enabled: true });
  assert.deepEqual(imgQuery, { key: ["archive-image-metadata", "hit-7"], enabled: true });
});

test("UploadDialog triggers indexing after upload loop even when final file fails, surfaces fatal HTTP errors, and resets input values", async () => {
  class FakeArchiveApiError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }

  let uploadCalls = [];
  let startIndexingCalls = 0;
  let uploadBehavior = async ({ relativePath }) => ({ target_folder: "Uploads/Test", relativePath });

  const states = [];
  let stateIndex = 0;
  const { UploadButtonAndDialog } = loadSource("src/components/archive/upload-dialog.tsx", {
    react: {
      useRef: () => ({ current: null }),
      useState: (initial) => {
        const index = stateIndex++;
        if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
        return [states[index], (update) => { states[index] = typeof update === "function" ? update(states[index]) : update; }];
      },
    },
    "@/components/ui/button": { Button: (props) => ({ type: "button", props }) },
    "@/lib/archive-api": {
      ArchiveApiError: FakeArchiveApiError,
      archiveApi: {
        uploadFile: async (args) => {
          uploadCalls.push(args);
          return await uploadBehavior(args);
        },
        startIndexing: async () => {
          startIndexingCalls += 1;
        },
      },
    },
  });

  const render = () => {
    stateIndex = 0;
    return UploadButtonAndDialog();
  };

  // Open dialog
  let tree = render();
  const openBtn = find(tree, (node) => node.type === "button");
  openBtn.props.onClick();
  tree = render();

  // Select two files and verify input value is cleared after onChange
  const fileInputs = findAll(tree, (node) => node.type === "input" && node.props?.type === "file");
  assert.equal(fileInputs.length, 2);
  const filesInput = fileInputs[1];
  const fakeEvent = {
    target: {
      files: [{ name: "good.jpg" }, { name: "bad.exe" }],
      value: "C:\\fakepath\\good.jpg",
    },
  };
  filesInput.props.onChange(fakeEvent);
  assert.equal(fakeEvent.target.value, "", "file input should reset value so re-selecting same file works");

  // Case 1: First file succeeds, last file fails with 400 -> indexing still triggered once post-loop
  uploadBehavior = async ({ relativePath }) => {
    if (relativePath === "bad.exe") throw new FakeArchiveApiError(400, "Unsupported file type");
    return { target_folder: "Uploads/Event" };
  };
  tree = render();
  const uploadBtn = find(
    tree,
    (node) => typeof node.props?.children === "string" && node.props.children.startsWith("Upload ") && typeof node.props?.onClick === "function",
  );
  assert.ok(uploadBtn, "expected Upload submit button");
  uploadBtn.props.onClick();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(uploadCalls.length, 2);
  assert.equal(uploadCalls[0].triggerIndex, false);
  assert.equal(uploadCalls[1].triggerIndex, false);
  assert.equal(startIndexingCalls, 1, "startIndexing should run after loop when uploadedCount > 0");

  // Case 2: Fatal 507 error stops upload and surfaces clear error instead of swallowing into skippedCount
  uploadCalls = [];
  startIndexingCalls = 0;
  filesInput.props.onChange({
    target: { files: [{ name: "a.jpg" }, { name: "b.jpg" }], value: "a.jpg" },
  });
  uploadBehavior = async () => {
    throw new FakeArchiveApiError(507, "Insufficient storage space");
  };
  tree = render();
  const uploadBtn2 = find(
    tree,
    (node) => typeof node.props?.children === "string" && node.props.children.startsWith("Upload ") && typeof node.props?.onClick === "function",
  );
  uploadBtn2.props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  tree = render();
  assert.equal(uploadCalls.length, 1, "fatal error should abort remaining batch uploads");
  assert.equal(startIndexingCalls, 0);
  const alert = find(tree, (node) => node.props?.role === "alert");
  assert.ok(alert, "expected fatal error alert");
  assert.match(String(alert.props.children), /Insufficient storage space/);
});

test("PeoplePanel uses sequential setTimeout polling (no setInterval) and guards facesApi.apply with a synchronous ref", () => {
  const source = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/settings/people-panel.tsx"),
    "utf8",
  );
  assert.doesNotMatch(source, /\bsetInterval\s*\(/, "PeoplePanel must not use unguarded setInterval");
  assert.match(source, /window\.setTimeout\(/, "PeoplePanel should chain sequential setTimeout polls");
  assert.match(source, /useRef<Set<string>>/, "PeoplePanel should guard apply() with a synchronous useRef<Set<string>>");
  assert.match(source, /appliedJobIdsRef\.current\.has\(/);
  assert.match(source, /appliedJobIdsRef\.current\.add\(/);
});

test("AdminShell UserEditor renders read-only real role for roles outside non-super ADMIN scope and keys form on server data", () => {
  const states = [];
  let stateIndex = 0;
  const users = [
    {
      id: "u-super",
      display_name: "Root User",
      email: "root@iihs.ac.in",
      role: "SUPER_ADMIN",
      status: "ACTIVE",
      identity: "local",
    },
    {
      id: "u-emp",
      display_name: "Staff User",
      email: "staff@iihs.ac.in",
      role: "EMPLOYEE",
      status: "ACTIVE",
      identity: "local",
    },
  ];

  const { AdminShell } = loadSource("src/components/admin/admin-shell.tsx", {
    react: {
      useState: (initial) => {
        const index = stateIndex++;
        if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
        return [states[index], (update) => { states[index] = typeof update === "function" ? update(states[index]) : update; }];
      },
      useCallback: (fn) => fn,
      useEffect: () => {},
    },
    "next/link": { __esModule: true, default: "a" },
    "@/lib/admin-api": { adminApi: {} },
    "@/components/auth/session-actions": { SessionActions: () => null },
    "@/components/ui/button": { Button: (props) => ({ type: "button", props }) },
  });

  // Pre-seed users state (index 0 in AdminShell)
  states[0] = users;
  const tree = AdminShell({ isSuperAdmin: false });
  const editors = findAll(tree, (node) => typeof node.type === "function" && node.type.name === "UserEditor");
  assert.equal(editors.length, 2);

  // Render SUPER_ADMIN UserEditor as non-super ADMIN
  const superEditorTree = editors[0].type(editors[0].props);
  const superForm = find(superEditorTree, (node) => node.type === "form");
  assert.ok(superForm?.key?.includes("Root User:root@iihs.ac.in:SUPER_ADMIN:ACTIVE"));
  const superRoleSelect = find(superEditorTree, (node) => node.type === "select" && node.props?.name === "role");
  assert.ok(superRoleSelect, "expected role select for SUPER_ADMIN");
  assert.equal(superRoleSelect.props.disabled, true);
  assert.equal(superRoleSelect.props.value, "SUPER_ADMIN");
  assert.equal(superRoleSelect.props.children.props.children, "Super admin");

  // Render EMPLOYEE UserEditor as non-super ADMIN (editable)
  const empEditorTree = editors[1].type(editors[1].props);
  const empRoleSelect = find(empEditorTree, (node) => node.type === "select" && node.props?.name === "role");
  assert.ok(empRoleSelect);
  assert.equal(empRoleSelect.props.disabled, undefined);
  assert.equal(empRoleSelect.props.defaultValue, "EMPLOYEE");
});

test("PreviewPane validates download_url starts with /api/media/ before window.location.assign", async () => {
  const assignedUrls = [];
  const originalWindow = globalThis.window;
  globalThis.window = {
    location: { assign: (url) => assignedUrls.push(url) },
  };
  try {
    const { PreviewPane } = loadSource("src/components/archive/preview-pane.tsx", {
      react: {
        useRef: () => ({ current: null }),
        useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
      },
      "next/image": { __esModule: true, default: "img" },
      "@/lib/archive-types": { formatBytes: String },
      "@/lib/archive-api": {
        archiveApi: {
          mediaMetadata: async () => ({}),
          mediaStreamUrl: (id) => `/api/media/${id}/stream`,
        },
        ArchiveApiError: class ArchiveApiError extends Error {},
      },
      "@/components/ui/button": { Button: (props) => ({ type: "button", props }) },
    });

    const renderAndDownload = async (result) => {
      const tree = PreviewPane({
        result,
        metadataLoading: false,
        metadataError: null,
        imageMetadataLoading: false,
        imageMetadataError: null,
      });
      const btn = find(tree, (node) => node.props?.children === "Download original" && typeof node.props?.onClick === "function");
      assert.ok(btn, "expected Download original button");
      await btn.props.onClick();
    };

    await renderAndDownload({
      id: "doc/1",
      name: "report.pdf",
      folder: "Archive",
      kind: "document",
      download_url: "javascript:alert(1)",
    });
    await renderAndDownload({
      id: "doc-2",
      name: "safe.pdf",
      folder: "Archive",
      kind: "document",
      download_url: "/api/media/doc-2/download?token=abc",
    });

    assert.deepEqual(assignedUrls, [
      "/api/media/doc%2F1/download",
      "/api/media/doc-2/download?token=abc",
    ]);
  } finally {
    globalThis.window = originalWindow;
  }
});

test("StatusBar only renders feedback link for http(s) URLs", () => {
  const prevUrl = process.env.NEXT_PUBLIC_FEEDBACK_URL;
  try {
    process.env.NEXT_PUBLIC_FEEDBACK_URL = "javascript:alert(1)";
    const { StatusBar: UnsafeStatusBar } = loadSource("src/components/archive/status-bar.tsx");
    const unsafeTree = UnsafeStatusBar({
      resultCount: 1,
      query: "test",
      engineReady: true,
      backendUnavailable: false,
      indexedFiles: 10,
      searchError: null,
    });
    assert.equal(find(unsafeTree, (node) => node.type === "a"), null, "javascript: URL must not render");

    process.env.NEXT_PUBLIC_FEEDBACK_URL = "https://forms.iihs.ac.in/feedback";
    const { StatusBar: SafeStatusBar } = loadSource("src/components/archive/status-bar.tsx");
    const safeTree = SafeStatusBar({
      resultCount: 1,
      query: "test",
      engineReady: true,
      backendUnavailable: false,
      indexedFiles: 10,
      searchError: null,
    });
    const link = find(safeTree, (node) => node.type === "a");
    assert.ok(link, "https:// feedback URL should render");
    assert.match(link.props.href, /^https:\/\/forms\.iihs\.ac\.in\/feedback\?version=/);
  } finally {
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_FEEDBACK_URL;
    else process.env.NEXT_PUBLIC_FEEDBACK_URL = prevUrl;
  }
});

test("Providers registers auth QueryClient inside useEffect rather than render body", () => {
  let registeredInRender = 0;
  const effects = [];
  const { Providers } = loadSource("src/components/providers.tsx", {
    react: {
      useState: (initial) => [initial(), () => {}],
      useEffect: (fn) => effects.push(fn),
    },
    "@tanstack/react-query": {
      QueryClient: class FakeQueryClient {},
      QueryClientProvider: ({ children }) => children,
    },
    "@/lib/auth-api": {
      registerAuthQueryClient: () => {
        registeredInRender += 1;
      },
    },
  });

  Providers({ children: null });
  assert.equal(registeredInRender, 0, "registerAuthQueryClient must not run during render");
  assert.equal(effects.length, 1);
  effects[0]();
  assert.equal(registeredInRender, 1, "registerAuthQueryClient should run in useEffect");
});

test("RegisterForm guards async state updates after unmount", async () => {
  let resolveEnabled;
  let setEnabledCalled = 0;
  const effects = [];

  const { RegisterForm } = loadSource("src/components/auth/register-form.tsx", {
    react: {
      useState: (initial) => [
        initial,
        () => {
          setEnabledCalled += 1;
        },
      ],
      useEffect: (fn) => effects.push(fn),
    },
    "next/link": { __esModule: true, default: "a" },
    "@hookform/resolvers/zod": { zodResolver: () => () => ({}) },
    "react-hook-form": {
      useForm: () => ({
        register: () => ({}),
        control: {},
        handleSubmit: (fn) => fn,
        formState: { errors: {} },
      }),
      useWatch: () => "",
    },
    "@/components/auth/auth-primitives": {
      AuthField: () => null,
      AuthHeading: () => null,
      AuthSubmit: () => null,
      DemoNotice: () => null,
      PasswordField: () => null,
    },
    "@/lib/auth-schemas": { passwordStrength: () => 0, registerSchema: {} },
    "@/lib/auth-api": {
      authApi: {
        registrationEnabled: () => new Promise((resolve) => { resolveEnabled = resolve; }),
      },
    },
  });

  RegisterForm();
  assert.equal(effects.length, 1);
  const cleanup = effects[0]();
  assert.equal(typeof cleanup, "function");
  cleanup();
  resolveEnabled(true);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(setEnabledCalled, 0, "state setters must not run after unmount");
});

test("server-session strips trailing slashes from ARCHIVE_API_ORIGIN", async () => {
  const prevOrigin = process.env.ARCHIVE_API_ORIGIN;
  const prevFetch = globalThis.fetch;
  const requestedUrls = [];
  try {
    process.env.ARCHIVE_API_ORIGIN = "http://127.0.0.1:8000///";
    globalThis.fetch = async (url) => {
      requestedUrls.push(String(url));
      return {
        status: 200,
        ok: true,
        json: async () => ({
          id: "u1",
          display_name: "User",
          email: "u@iihs.ac.in",
          role: "EMPLOYEE",
          status: "ACTIVE",
          password_change_required: false,
        }),
      };
    };

    const { readServerSession } = loadSource("src/lib/server-session.ts", {
      "next/headers": {
        cookies: async () => ({
          get: (name) => (name === "__Host-iihs_session" ? { value: "tok" } : undefined),
        }),
      },
      "next/navigation": { redirect: () => {} },
    });

    const user = await readServerSession();
    assert.equal(user?.id, "u1");
    assert.deepEqual(requestedUrls, ["http://127.0.0.1:8000/auth/session"]);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevOrigin === undefined) delete process.env.ARCHIVE_API_ORIGIN;
    else process.env.ARCHIVE_API_ORIGIN = prevOrigin;
  }
});
