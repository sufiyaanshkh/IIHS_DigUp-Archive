import { authApi } from "@/lib/auth-api";

export class CatalogApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = "CatalogApiError";
  }
}

export type CatalogStatus = {
  enabled: boolean;
  drive_count: number;
  folder_count: number;
  ssd_count: number;
  anomaly_count: number;
  last_import_at: string | null;
  last_import_filename: string | null;
};

export type CatalogAnomaly = {
  drive_id: number;
  sheet_name: string;
  severity: "critical" | "warning";
  code: string;
  message: string;
};

export type CatalogDrive = {
  id: number;
  sheet_name: string;
  display_name: string;
  category: string;
  capacity_gb: number | null;
  utilised_gb: number | null;
  available_gb: number | null;
  utilisation_pct: number | null;
  health: string | null;
  format: string | null;
  moved_to_nas: string | null;
  nas_link: string | null;
  freefilesync_done: string | null;
  updated_by: string | null;
  updated_date: string | null;
  drive_footage: string | null;
  comments: string | null;
  anomalies?: CatalogAnomaly[];
  anomalies_json?: string | null;
  equipment_location?: string | null;
  equipment_serial?: string | null;
  updated_at: string | null;
};

export type CatalogFolder = {
  id: number;
  drive_id: number;
  folder_name: string;
  size_pre_gb: number | null;
  size_post_gb: number | null;
  effective_size_gb: number | null;
  cleanup_status: string | null;
  nas_ingest_status: string | null;
  updated_by: string | null;
  notes: string | null;
  project_slug: string | null;
  project_name: string | null;
  parsed_year: number | string | null;
  parsed_city: string | null;
  updated_at: string | null;
};

export type CatalogProjectRollup = {
  slug: string;
  name: string;
  drive_count: number;
  folder_count: number;
  total_gb: number;
};

export type CatalogProjectSummary = {
  slug: string;
  name: string;
  drive_count: number;
  folder_count: number;
  total_gb: number;
  nas_ingested_folders: number;
  cleanup_complete_folders: number;
  years: string[];
  cities: string[];
  drive_names: string[];
};

export type CatalogProjectFolder = CatalogFolder & {
  drive_sheet_name: string;
  drive_display_name: string;
  drive_health: string | null;
  moved_to_nas: string | null;
};

export type CatalogProjectDetail = {
  project: CatalogProjectSummary;
  drives: CatalogDrive[];
  folders: CatalogProjectFolder[];
};

export type CatalogOfflineMatch = {
  folder_id: number;
  drive_id: number;
  sheet_name: string;
  drive_display_name: string;
  drive_health: string | null;
  moved_to_nas: string | null;
  folder_name: string;
  effective_size_gb: number | null;
  cleanup_status: string | null;
  nas_ingest_status: string | null;
  project_slug: string | null;
  project_name: string | null;
  parsed_year: string | number | null;
  parsed_city: string | null;
  updated_by: string | null;
  notes: string | null;
};

export type CatalogOfflineSearchResponse = {
  query: string;
  total: number;
  matches: CatalogOfflineMatch[];
};

export type CatalogTimelineFolder = {
  folder_id: number;
  drive_id: number;
  sheet_name: string;
  drive_display_name: string;
  drive_health: string | null;
  moved_to_nas: string | null;
  folder_name: string;
  effective_size_gb: number | null;
  cleanup_status: string | null;
  nas_ingest_status: string | null;
  project_slug: string | null;
  project_name: string | null;
  parsed_year: string | number | null;
  parsed_month?: number | null;
  parsed_city: string | null;
  updated_by: string | null;
  notes: string | null;
};

export type CatalogTimelineMonth = {
  month: number | null;
  label: string;
  folder_count: number;
  total_gb: number;
  date_from: string | null;
  date_to: string | null;
};

export type CatalogTimelineYear = {
  year: string;
  date_from?: string | null;
  date_to?: string | null;
  folder_count: number;
  drive_count: number;
  total_gb: number;
  projects: string[];
  cities: string[];
  months?: CatalogTimelineMonth[];
  folders: CatalogTimelineFolder[];
};

export type CatalogReclassifyResponse = {
  total_folders: number;
  updated_count: number;
  project_count: number;
};

export type CatalogTimelineResponse = {
  total_folders: number;
  total_gb: number;
  years: CatalogTimelineYear[];
};

export type CatalogPlaceGroup = {
  city: string;
  slug: string;
  folder_count: number;
  drive_count: number;
  total_gb: number;
  years: string[];
  projects: string[];
  folders: CatalogTimelineFolder[];
};

export type CatalogPlacesResponse = {
  total_places: number;
  total_placed_folders: number;
  unplaced_folder_count: number;
  places: CatalogPlaceGroup[];
};

export type CatalogDuplicateCopy = {
  folder_id: number;
  drive_id: number;
  sheet_name: string;
  drive_display_name: string;
  drive_health: string | null;
  moved_to_nas: string | null;
  folder_name: string;
  effective_size_gb: number;
  cleanup_status: string | null;
  nas_ingest_status: string | null;
};

export type CatalogDuplicateGroup = {
  normalized_name: string;
  display_name: string;
  project_slug: string | null;
  project_name: string | null;
  drive_count: number;
  copy_count: number;
  total_gb: number;
  reclaimable_gb: number;
  copies: CatalogDuplicateCopy[];
};

export type CatalogCopyPair = {
  primary_drive_id: number;
  primary_sheet_name: string;
  primary_health: string | null;
  primary_utilised_gb: number;
  copy_drive_id: number;
  copy_sheet_name: string;
  copy_health: string | null;
  copy_utilised_gb: number;
  shared_folder_count: number;
  shared_gb: number;
  freefilesync_done: string | null;
  match_reason: string;
};

export type CatalogDuplicatesResponse = {
  summary: {
    duplicate_group_count: number;
    duplicate_folder_copies: number;
    reclaimable_gb: number;
    copy_pair_count: number;
    unverified_copy_pairs: number;
  };
  folder_duplicates: CatalogDuplicateGroup[];
  drive_copy_pairs: CatalogCopyPair[];
};

export type SavedFilter = {
  id: number;
  name: string;
  query: string;
  kind: string;
  people_ids: string[];
  project_slug: string;
  year: string;
  city: string;
  created_at: string;
};

export type CreateSavedFilterBody = {
  name: string;
  query?: string;
  kind?: string;
  people_ids?: string[];
  project_slug?: string;
  year?: string;
  city?: string;
};

export type CatalogImportRecord = {
  id: number;
  filename: string;
  imported_by: string;
  imported_at: string;
  drive_count: number;
  folder_count: number;
  ssd_count: number;
  anomaly_count: number;
};

export type CatalogOverviewSummary = {
  total_capacity_tb: number;
  total_utilised_tb: number;
  total_available_tb: number;
  utilisation_pct: number;
  media_lab_capacity_tb: number;
  media_lab_utilised_tb: number;
  campus_capacity_tb: number;
  campus_utilised_tb: number;
  drive_count: number;
  folder_count: number;
  ssd_count: number;
  health_counts: {
    Good: number;
    OK: number;
    Critical: number;
    Dead: number;
    Unknown: number;
  };
  nas_migrated_count: number;
};

export type CatalogOverview = {
  enabled: boolean;
  summary: CatalogOverviewSummary;
  drives: CatalogDrive[];
  anomalies: CatalogAnomaly[];
  projects: CatalogProjectRollup[];
  last_import: CatalogImportRecord | null;
};

export type CatalogDriveDetail = {
  drive: CatalogDrive;
  folders: CatalogFolder[];
  anomalies: CatalogAnomaly[];
};

export type CatalogSsd = {
  id: number;
  item_id: string | null;
  item_name: string;
  size_label: string | null;
  assigned_to: string | null;
  status: string | null;
  backup_on_hdd: string | null;
  notes: string | null;
  available_storage: string | null;
  equipment_location?: string | null;
  equipment_serial?: string | null;
  updated_at: string | null;
};

export type CatalogDrivePatch = Partial<
  Pick<CatalogDrive, "health" | "moved_to_nas" | "nas_link" | "freefilesync_done" | "updated_by" | "comments">
>;

export type CatalogFolderPatch = Partial<
  Pick<CatalogFolder, "cleanup_status" | "nas_ingest_status" | "updated_by" | "notes">
>;

export type CatalogSsdPatch = Partial<
  Pick<CatalogSsd, "assigned_to" | "status" | "backup_on_hdd" | "available_storage" | "notes">
>;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = init?.method?.toUpperCase() ?? "GET";
  const needsCsrf = method !== "GET" && method !== "HEAD";
  const csrfHeaders = needsCsrf ? await authApi.csrfHeaders() : {};
  const send = (headers: Record<string, string>) =>
    fetch(path, {
      ...init,
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        ...(init?.headers as Record<string, string> | undefined),
        ...headers,
      },
    });
  let response = await send(csrfHeaders);
  if (needsCsrf && response.status === 403) {
    response = await send(await authApi.refreshCsrfHeaders());
  }
  if (response.status === 401 && typeof window !== "undefined") {
    window.location.replace("/");
  }
  if (!response.ok) {
    let detail = `Request failed (${response.status})`;
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string" && body.detail.trim()) {
        detail = body.detail;
      }
    } catch {
      /* Fallback to HTTP status message when response is not JSON. */
    }
    throw new CatalogApiError(response.status, detail);
  }
  return response.json() as Promise<T>;
}

const jsonPatch = (body: unknown): RequestInit => ({
  method: "PATCH",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const catalogApi = {
  status: () => request<CatalogStatus>("/api/catalog/status"),
  overview: () => request<CatalogOverview>("/api/catalog/overview"),
  driveDetail: (driveId: number | string) =>
    request<CatalogDriveDetail>(`/api/catalog/drives/${encodeURIComponent(String(driveId))}`),
  importWorkbook: (file: File) => {
    const formData = new FormData();
    formData.append("file", file);
    return request<{ import: CatalogImportRecord; anomalies_count: number }>("/api/catalog/import", {
      method: "POST",
      body: formData,
    });
  },
  updateDrive: (driveId: number | string, patch: CatalogDrivePatch) =>
    request<{ drive: CatalogDrive }>(`/api/catalog/drives/${encodeURIComponent(String(driveId))}`, jsonPatch(patch)),
  updateFolder: (folderId: number | string, patch: CatalogFolderPatch) =>
    request<{ folder: CatalogFolder }>(
      `/api/catalog/folders/${encodeURIComponent(String(folderId))}`,
      jsonPatch(patch),
    ),
  ssds: () => request<{ ssds: CatalogSsd[] }>("/api/catalog/ssds"),
  updateSsd: (ssdId: number | string, patch: CatalogSsdPatch) =>
    request<{ ssd: CatalogSsd }>(`/api/catalog/ssds/${encodeURIComponent(String(ssdId))}`, jsonPatch(patch)),
  exportCsvUrl: () => "/api/catalog/export.csv",
  projects: () => request<{ projects: CatalogProjectSummary[] }>("/api/catalog/projects"),
  projectDetail: (slug: string) =>
    request<CatalogProjectDetail>(`/api/catalog/projects/${encodeURIComponent(slug)}`),
  offlineSearch: ({
    q,
    project,
    city,
    year,
    limit,
  }: {
    q?: string;
    project?: string;
    city?: string;
    year?: string;
    limit?: number;
  } = {}) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (project) params.set("project", project);
    if (city) params.set("city", city);
    if (year) params.set("year", year);
    if (limit != null) params.set("limit", String(limit));
    const qs = params.toString();
    return request<CatalogOfflineSearchResponse>(`/api/catalog/offline-search${qs ? `?${qs}` : ""}`);
  },
  savedFilters: () => request<{ filters: SavedFilter[] }>("/api/catalog/saved-filters"),
  createSavedFilter: (body: CreateSavedFilterBody) =>
    request<{ filter: SavedFilter }>("/api/catalog/saved-filters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  deleteSavedFilter: (id: number | string) =>
    request<{ deleted: boolean; id: number }>(`/api/catalog/saved-filters/${encodeURIComponent(String(id))}`, {
      method: "DELETE",
    }),
  timeline: ({ project, city }: { project?: string; city?: string } = {}) => {
    const params = new URLSearchParams();
    if (project) params.set("project", project);
    if (city) params.set("city", city);
    const qs = params.toString();
    return request<CatalogTimelineResponse>(`/api/catalog/timeline${qs ? `?${qs}` : ""}`);
  },
  places: ({ project, year }: { project?: string; year?: string } = {}) => {
    const params = new URLSearchParams();
    if (project) params.set("project", project);
    if (year) params.set("year", year);
    const qs = params.toString();
    return request<CatalogPlacesResponse>(`/api/catalog/places${qs ? `?${qs}` : ""}`);
  },
  duplicates: () => request<CatalogDuplicatesResponse>("/api/catalog/duplicates"),
  reclassify: () =>
    request<CatalogReclassifyResponse>("/api/catalog/reclassify", {
      method: "POST",
    }),
};
