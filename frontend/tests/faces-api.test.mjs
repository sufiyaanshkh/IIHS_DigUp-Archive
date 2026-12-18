import test from "node:test";
import assert from "node:assert/strict";
import { loadSource } from "./source-loader.mjs";

const { facesApi, FaceApiError, canApplyEnrollment, buildEnrollmentEdits } = loadSource(
  "src/lib/faces-api.ts",
  { "@/lib/auth-api": { authApi: { csrfHeaders: async () => ({ "X-CSRF-Token": "token" }) } } },
);

test("enrollment API sends same-origin, no-store, CSRF-protected requests", async () => {
  const originalFetch = global.fetch;
  let captured;
  global.fetch = async (url, init) => {
    captured = { url, init };
    return { ok: true, status: 202, json: async () => ({ id: "job", state: "queued" }) };
  };
  try {
    const response = await facesApi.preview("opaque-volume-ref", "Staff/Priya");
    assert.equal(response.id, "job");
    assert.equal(captured.url, "/api/faces/enrollment/preview");
    assert.equal(captured.init.method, "POST");
    assert.equal(captured.init.credentials, "same-origin");
    assert.equal(captured.init.cache, "no-store");
    assert.equal(captured.init.headers["X-CSRF-Token"], "token");
    assert.deepEqual(JSON.parse(captured.init.body), {
      root_id: "opaque-volume-ref",
      relative_path: "Staff/Priya",
    });
  } finally {
    global.fetch = originalFetch;
  }
});

test("structured source-exclusion conflicts retain the one-click action reference", async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: false,
    status: 409,
    json: async () => ({
      detail: {
        detail: "Enrollment folder is inside an indexed source.",
        requires_exclusion: true,
        directory_ref: "opaque-directory-ref",
        action: "add_exclusion",
      },
    }),
  });
  try {
    await assert.rejects(facesApi.preview("opaque-volume-ref", "Staff"), (error) => {
      assert.ok(error instanceof FaceApiError);
      assert.equal(error.status, 409);
      assert.equal(error.details.directory_ref, "opaque-directory-ref");
      assert.equal(error.details.requires_exclusion, true);
      return true;
    });
  } finally {
    global.fetch = originalFetch;
  }
});

test("media scan controls use authenticated same-origin no-store requests", async () => {
  const originalFetch = global.fetch;
  const captured = [];
  global.fetch = async (url, init) => {
    captured.push({ url, init });
    return {
      ok: true,
      status: 202,
      json: async () => ({ state: "queued", done: 0, total: 4, detections: 0, errors: 0 }),
    };
  };
  try {
    await facesApi.scan({ person_id: "person-1" });
    await facesApi.scan({ rescan_all: true });
    await facesApi.stopScan();
    await facesApi.scanStatus();
    assert.deepEqual(captured.map(({ url }) => url), [
      "/api/faces/scan", "/api/faces/scan", "/api/faces/scan/stop", "/api/faces/scan",
    ]);
    assert.deepEqual(JSON.parse(captured[0].init.body), { person_id: "person-1" });
    assert.deepEqual(JSON.parse(captured[1].init.body), { rescan_all: true });
    assert.equal(captured[2].init.method, "POST");
    assert.equal(captured[3].init.method, undefined);
    for (const { init } of captured) {
      assert.equal(init.credentials, "same-origin");
      assert.equal(init.cache, "no-store");
    }
    assert.equal(captured[0].init.headers["X-CSRF-Token"], "token");
    assert.equal(captured[2].init.headers["X-CSRF-Token"], "token");
  } finally {
    global.fetch = originalFetch;
  }
});

test("review and calibration endpoints authenticate reads and protect writes with CSRF", async () => {
  const originalFetch = global.fetch;
  const captured = [];
  global.fetch = async (url, init) => {
    captured.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ detections: [], total: 0 }) };
  };
  try {
    await facesApi.reviewQueue(10, 20);
    await facesApi.reviewDetection("detection-id", {
      action: "someone_else",
      person_id: "person-id",
      reason: "Synthetic review",
    });
    await facesApi.calibration();
    await facesApi.runCalibration(0.01);
    await facesApi.setAutoAccept(true);
    assert.deepEqual(captured.map(({ url }) => url), [
      "/api/faces/review?limit=10&offset=20",
      "/api/faces/review/detection-id",
      "/api/faces/calibration",
      "/api/faces/calibration",
      "/api/faces/calibration/auto-accept",
    ]);
    assert.equal(captured[0].init.method, undefined);
    assert.equal(captured[1].init.method, "POST");
    assert.deepEqual(JSON.parse(captured[1].init.body), {
      action: "someone_else",
      person_id: "person-id",
      reason: "Synthetic review",
    });
    assert.equal(captured[2].init.method, undefined);
    assert.equal(captured[3].init.method, "POST");
    assert.deepEqual(JSON.parse(captured[3].init.body), { target_false_match_rate: 0.01 });
    assert.equal(captured[4].init.method, "PUT");
    assert.deepEqual(JSON.parse(captured[4].init.body), { enabled: true });
    for (const { init } of captured) {
      assert.equal(init.credentials, "same-origin");
      assert.equal(init.cache, "no-store");
    }
    for (const { init } of captured.filter(({ init }) => init.method)) {
      assert.equal(init.headers["X-CSRF-Token"], "token");
    }
  } finally {
    global.fetch = originalFetch;
  }
});

test("privacy governance API uses authenticated no-store requests and CSRF on writes", async () => {
  const originalFetch = global.fetch;
  const captured = [];
  global.fetch = async (url, init) => {
    captured.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({ events: [], total: 0 }),
    };
  };
  try {
    await facesApi.audit();
    await facesApi.retention();
    await facesApi.saveRetention({
      former_employee_days: 365,
      review_detection_days: 90,
    });
    await facesApi.purgeRetention();
    await facesApi.killSwitch("PURGE ALL FACE DATA");
    assert.deepEqual(captured.map(({ url }) => url), [
      "/api/faces/audit",
      "/api/faces/retention",
      "/api/faces/retention",
      "/api/faces/retention/purge",
      "/api/faces/kill-switch",
    ]);
    assert.deepEqual(JSON.parse(captured[2].init.body), {
      former_employee_days: 365,
      review_detection_days: 90,
    });
    assert.deepEqual(JSON.parse(captured[4].init.body), {
      confirmation: "PURGE ALL FACE DATA",
    });
    for (const { init } of captured) {
      assert.equal(init.credentials, "same-origin");
      assert.equal(init.cache, "no-store");
    }
    for (const { init } of captured.filter(({ init }) => init.method)) {
      assert.equal(init.headers["X-CSRF-Token"], "token");
    }
  } finally {
    global.fetch = originalFetch;
  }
});

test("review state allows Apply only after a completed preview with a selected person", () => {
  const job = {
    id: "job",
    state: "ready",
    progress: { done: 1, total: 1 },
    error: null,
    relative_path: "Staff",
    people: [{ id: "person", folder: "Priya", skipped: false }],
    apply_result: null,
  };
  assert.equal(canApplyEnrollment(job), true);
  assert.equal(canApplyEnrollment({ ...job, state: "running" }), false);
  assert.equal(canApplyEnrollment({ ...job, people: [{ ...job.people[0], skipped: true }] }), false);
  assert.deepEqual(buildEnrollmentEdits(job.people, {
    Priya: { folder: "Priya", skip: true, exclude_photos: ["Priya/blur.png"] },
  }), [{ folder: "Priya", skip: true, exclude_photos: ["Priya/blur.png"] }]);
});
