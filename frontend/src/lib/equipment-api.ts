import { authApi } from "@/lib/auth-api";

export class EquipmentApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = "EquipmentApiError";
  }
}

export type EquipmentItem = {
  id: number;
  sheet_name: string;
  location_group: string;
  category: string;
  item_name: string;
  usage_freq: string;
  quantity: number | null;
  serial_number: string;
  warranty_expiry: string;
  dimensions: string;
  status: string;
  issue: string;
  physical_location: string;
  last_verified_date: string;
  assigned_to: string;
  verified_by: string;
  doc_link: string;
  po_number: string;
  invoice_number: string;
  comments: string;
  is_dead_asset: boolean;
  is_stale_verification: boolean;
  linked_drive_id: number | null;
  linked_ssd_id: number | null;
  updated_at: string | null;
};

export type EquipmentSummary = {
  total: number;
  good: number;
  needs_servicing: number;
  missing: number;
  dead: number;
  stale_verification: number;
  linked_storage: number;
};

export type EquipmentListResponse = {
  items: EquipmentItem[];
  summary: EquipmentSummary;
  locations: string[];
  categories: string[];
};

export type EquipmentListParams = {
  q?: string;
  location?: string;
  category?: string;
  status?: string;
  stale_only?: boolean;
  include_dead?: boolean;
};

export type EquipmentPatch = {
  status?: string | null;
  assigned_to?: string | null;
  physical_location?: string | null;
  issue?: string | null;
  comments?: string | null;
  verified_by?: string | null;
  last_verified_date?: string | null;
};

export type EquipmentImportResult = {
  filename: string;
  imported_by: string;
  imported_at: string;
  item_count: number;
  dead_count: number;
  linked_drives: number;
  linked_ssds: number;
  parsed_sheets: string[];
  skipped_sheets: string[];
  skipped_sheets_count: number;
};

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
    throw new EquipmentApiError(response.status, detail);
  }
  return response.json() as Promise<T>;
}

function buildQuery(params: EquipmentListParams = {}): string {
  const search = new URLSearchParams();
  if (params.q) search.set("q", params.q);
  if (params.location) search.set("location", params.location);
  if (params.category) search.set("category", params.category);
  if (params.status) search.set("status", params.status);
  if (params.stale_only) search.set("stale_only", "true");
  if (params.include_dead !== undefined) search.set("include_dead", params.include_dead ? "true" : "false");
  const qs = search.toString();
  return qs ? `?${qs}` : "";
}

export const equipmentApi = {
  list: (params: EquipmentListParams = {}) =>
    request<EquipmentListResponse>(`/api/catalog/equipment${buildQuery(params)}`),

  importWorkbook: (file: File) => {
    const formData = new FormData();
    formData.append("file", file);
    return request<{ import: EquipmentImportResult }>("/api/catalog/import-equipment", {
      method: "POST",
      body: formData,
    });
  },

  update: (id: number | string, patch: EquipmentPatch) =>
    request<{ item: EquipmentItem }>(`/api/catalog/equipment/${encodeURIComponent(String(id))}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }),

  verifyToday: (id: number | string, verifiedBy?: string) =>
    request<{ item: EquipmentItem }>(`/api/catalog/equipment/${encodeURIComponent(String(id))}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(verifiedBy ? { verified_by: verifiedBy } : {}),
    }),

  exportCsvUrl: (params: EquipmentListParams = {}) =>
    `/api/catalog/equipment/export.csv${buildQuery(params)}`,
};
