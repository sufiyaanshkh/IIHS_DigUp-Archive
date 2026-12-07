import { authApi } from "@/lib/auth-api";

export type FacePersonStatus = "active" | "former" | "opted_out";
export type FaceConsentState = "unknown" | "pending" | "consented" | "lawful_basis" | "opted_out";

export type FaceStatus = {
  enabled: boolean;
  model_id: string;
  counts: {
    people: number;
    enrollment_images: number;
    media_files: number;
    media_files_by_status: Record<string, number>;
    detections: number;
    pending_review: number;
  };
  worker_state: string;
  scan: FaceScanStatus;
  enrollment?: {
    state: string;
    done: number;
    total: number;
    relative_path: string | null;
  };
};

export type FaceScanStatus = {
  state: string;
  done: number;
  total: number;
  detections: number;
  errors: number;
  message: string | null;
  person_id?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  priority_lowered?: boolean;
};

export type EnrollmentPhoto = {
  id: string;
  relative_path: string;
  face_count: number;
  face_size: number | null;
  sharpness: number | null;
  pose_estimate: string;
  detector_score: number | null;
  status: string;
  reason: string | null;
  crop_id: string | null;
};

export type EnrollmentPerson = {
  id: string;
  folder: string;
  display_name: string;
  employee_id: string | null;
  email: string | null;
  status: FacePersonStatus;
  photos_found: number;
  usable_photos: number;
  issues: string[];
  photos: EnrollmentPhoto[];
  skipped: boolean;
};

export type EnrollmentJob = {
  id: string;
  state: "queued" | "running" | "ready" | "failed" | "applied";
  progress: { done: number; total: number };
  error: string | null;
  relative_path: string;
  people: EnrollmentPerson[];
  apply_result: { people_created: number; photos_stored: number; photos_skipped: number } | null;
};

export type FacePerson = {
  id: string;
  display_name: string;
  status: FacePersonStatus;
  employee_id: string | null;
  email: string | null;
  consent_state: FaceConsentState;
  consent_at: string | null;
  notice_version: string | null;
  consent_basis_note: string | null;
  former_at: string | null;
  created_at: string;
  reference_count: number;
};

export type FacePersonUpdate = Partial<Pick<
  FacePerson,
  "display_name" | "status" | "employee_id" | "email" | "consent_state" | "consent_at" |
  "notice_version" | "consent_basis_note"
>>;

export type FaceRetentionPolicy = {
  former_employee_days: number | null;
  review_detection_days: number | null;
  last_run: {
    former_people_purged: number;
    review_detections_purged: number;
    completed_at: string;
  } | null;
  last_error: string | null;
};

export type FaceAuditEvent = {
  actor_user_id: string;
  action: string;
  target_person_id: string | null;
  request_id: string | null;
  created_at: string;
};

export type FaceDirectoryPerson = {
  id: string;
  display_name: string;
  employee_id: string | null;
  image_count: number;
  video_count: number;
  total_appearances: number;
  has_avatar: boolean;
};

export type FaceReviewItem = {
  detection_id: string;
  media_id: string;
  name: string;
  kind: "image" | "video";
  preview_url: string;
  frame_ms: number | null;
  bbox: [number, number, number, number];
  person_id: string;
  person_name: string;
};

export type FaceReviewQueue = {
  detections: FaceReviewItem[];
  total: number;
  limit: number;
  offset: number;
};

export type FaceCalibrationMetric = {
  true_positive: number;
  false_positive: number;
  true_negative: number;
  false_negative: number;
  precision: number;
  recall: number;
  false_match_rate: number;
  positive_count: number;
  negative_count: number;
};

export type FaceCalibration = {
  valid: boolean;
  model_id: string;
  pipeline_version: string;
  target_false_match_rate: number;
  validation_count: number;
  positives: number;
  negatives: number;
  auto_accept_enabled: boolean;
  thresholds: {
    global: { review: number; auto_accept: number };
    by_person: Record<string, { review: number; auto_accept: number }>;
  };
  metrics: {
    overall: FaceCalibrationMetric;
    by_person: Array<FaceCalibrationMetric & { person_id: string; display_name: string }>;
    by_group: Array<FaceCalibrationMetric & { group: string }>;
  };
  calibrated_at: string;
};

export type FaceCalibrationStatus = {
  calibration: FaceCalibration | null;
  valid_for_current_pipeline: boolean;
  can_enable_auto_accept: boolean;
};

export type EnrollmentEdit = {
  folder: string;
  skip?: boolean;
  rename_to?: string;
  merge_into?: string;
  exclude_photos?: string[];
  status?: FacePersonStatus;
  employee_id?: string | null;
  email?: string | null;
  consent_state?: FaceConsentState;
  consent_at?: string | null;
  notice_version?: string | null;
  consent_basis_note?: string | null;
};

export class FaceApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "FaceApiError";
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = init?.method?.toUpperCase() ?? "GET";
  const needsCsrf = method !== "GET" && method !== "HEAD";
  const csrfHeaders = needsCsrf ? await authApi.csrfHeaders() : {};
  const send = (headers: Record<string, string>) => fetch(path, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      Accept: "application/json",
      ...init?.headers,
      ...headers,
    },
  });
  let response = await send(csrfHeaders);
  if (needsCsrf && response.status === 403) {
    response = await send(await authApi.refreshCsrfHeaders());
  }
  if (response.status === 401 && typeof window !== "undefined") window.location.replace("/");
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let details: Record<string, unknown> | undefined;
    try {
      const body = await response.json() as { detail?: unknown };
      if (typeof body.detail === "string") message = body.detail;
      else if (body.detail && typeof body.detail === "object" && !Array.isArray(body.detail)) {
        details = body.detail as Record<string, unknown>;
        if (typeof details.detail === "string") message = details.detail;
      }
    } catch {
      message = `Request failed (${response.status})`;
    }
    throw new FaceApiError(response.status, message, details);
  }
  return response.json() as Promise<T>;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export function canApplyEnrollment(job: EnrollmentJob | null): boolean {
  return job?.state === "ready" && job.people.some((person) => !person.skipped);
}

export function buildEnrollmentEdits(
  people: EnrollmentPerson[],
  edits: Record<string, EnrollmentEdit>,
): EnrollmentEdit[] {
  return people.map((person) => ({
    ...(edits[person.folder] ?? {}),
    folder: person.folder,
  }));
}

export const facesApi = {
  status: () => request<FaceStatus>("/api/faces/status"),
  audit: () => request<{ events: FaceAuditEvent[]; total: number }>("/api/faces/audit"),
  retention: () => request<FaceRetentionPolicy>("/api/faces/retention"),
  saveRetention: (policy: Pick<FaceRetentionPolicy, "former_employee_days" | "review_detection_days">) =>
    request<FaceRetentionPolicy>("/api/faces/retention", json("PUT", policy)),
  purgeRetention: () => request<{
    former_people_purged: number;
    review_detections_purged: number;
    completed_at?: string;
  }>("/api/faces/retention/purge", json("POST", {})),
  killSwitch: (confirmation: string) => request<{
    enabled: boolean;
    purged_people: number;
    purged_media: number;
  }>("/api/faces/kill-switch", json("POST", { confirmation })),
  searchPeople: async () => (await request<{
    people: Array<Pick<FacePerson, "id" | "display_name">>;
  }>("/api/faces/search-people")).people,
  identifiedPeople: async () => (await request<{
    people: Array<{ id: string; name: string; count: number }>;
  }>("/api/faces/identified-people")).people,
  directory: async () => (await request<{
    people: FaceDirectoryPerson[];
  }>("/api/faces/directory")).people,
  personAvatarUrl: (personId: string) => `/api/faces/people/${encodeURIComponent(personId)}/avatar`,
  preview: (root_id: string, relative_path: string) => request<EnrollmentJob>(
    "/api/faces/enrollment/preview",
    json("POST", { root_id, relative_path }),
  ),
  job: (jobId: string) => request<EnrollmentJob>(`/api/faces/jobs/${encodeURIComponent(jobId)}`),
  activeEnrollment: async () => (await request<{ job: EnrollmentJob | null }>("/api/faces/enrollment/active")).job,
  apply: (jobId: string, edits: EnrollmentEdit[]) => request<NonNullable<EnrollmentJob["apply_result"]>>(
    "/api/faces/enrollment/apply",
    json("POST", { job_id: jobId, edits }),
  ),
  cropUrl: (cropId: string) => `/api/faces/crops/${encodeURIComponent(cropId)}`,
  people: async () => (await request<{ people: FacePerson[] }>("/api/faces/people")).people,
  updatePerson: (personId: string, changes: FacePersonUpdate) => request<FacePerson>(
    `/api/faces/people/${encodeURIComponent(personId)}`,
    json("PATCH", changes),
  ),
  deletePerson: (personId: string, confirmation: string) => request<{ deleted: boolean }>(
    `/api/faces/people/${encodeURIComponent(personId)}`,
    { ...json("DELETE", { confirmation }) },
  ),
  notice: () => request<{ text: string }>("/api/faces/notice"),
  saveNotice: (text: string) => request<{ text: string }>(
    "/api/faces/notice",
    json("PUT", { text }),
  ),
  scan: (options: { person_id?: string; rescan_all?: boolean } = {}) => request<FaceScanStatus>(
    "/api/faces/scan",
    json("POST", options),
  ),
  scanStatus: () => request<FaceScanStatus>("/api/faces/scan"),
  stopScan: () => request<FaceScanStatus>(
    "/api/faces/scan/stop",
    json("POST", {}),
  ),
  reviewQueue: (limit = 25, offset = 0) => request<FaceReviewQueue>(
    `/api/faces/review?limit=${limit}&offset=${offset}`,
  ),
  reviewDetection: (
    detectionId: string,
    decision: { action: "confirm" | "reject" | "someone_else"; person_id?: string; reason: string },
  ) => request<{
    detection_id: string;
    status: string;
    reference_added: boolean;
    reference_reason: string;
    hard_negative_stored: boolean;
  }>(`/api/faces/review/${encodeURIComponent(detectionId)}`, json("POST", decision)),
  calibration: () => request<FaceCalibrationStatus>("/api/faces/calibration"),
  runCalibration: (target_false_match_rate = 0.01) => request<FaceCalibrationStatus>(
    "/api/faces/calibration",
    json("POST", { target_false_match_rate }),
  ),
  setAutoAccept: (enabled: boolean) => request<FaceCalibrationStatus>(
    "/api/faces/calibration/auto-accept",
    json("PUT", { enabled }),
  ),
  reset: () => request<{ reset: boolean; cleared_people: number; cleared_media: number }>(
    "/api/faces/reset",
    json("POST", {}),
  ),
};
