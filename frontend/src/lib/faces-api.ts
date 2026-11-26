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
  created_at: string;
  reference_count: number;
};

export type FacePersonUpdate = Partial<Pick<
  FacePerson,
  "display_name" | "status" | "employee_id" | "email" | "consent_state" | "consent_at" | "notice_version"
>>;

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
  const csrfHeaders = method !== "GET" && method !== "HEAD" ? await authApi.csrfHeaders() : {};
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      Accept: "application/json",
      ...init?.headers,
      ...csrfHeaders,
    },
  });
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
  searchPeople: async () => (await request<{
    people: Array<Pick<FacePerson, "id" | "display_name">>;
  }>("/api/faces/search-people")).people,
  preview: (root_id: string, relative_path: string) => request<EnrollmentJob>(
    "/api/faces/enrollment/preview",
    json("POST", { root_id, relative_path }),
  ),
  job: (jobId: string) => request<EnrollmentJob>(`/api/faces/jobs/${encodeURIComponent(jobId)}`),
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
};
