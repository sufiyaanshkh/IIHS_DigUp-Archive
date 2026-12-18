import type { ArchiveListing, DigUpKind, EnginePrewarm, EngineReload, EngineStatus, FaceOverlayItem, ImageMetadata, IndexingStatus, MediaMetadata, PersonSearchFilters, SearchKind, SearchMode, SearchResponse, SearchScope } from "@/lib/archive-types";

export type SimilarSearchResponse = SearchResponse & {
  source_handle: string;
  source_name: string;
  derived_terms: string[];
};
import { authApi } from "@/lib/auth-api";

async function request<T>(path: string, init?: RequestInit, csrf = false): Promise<T> {
  const csrfHeaders = csrf ? await authApi.csrfHeaders() : {};
  const send = (headers: Record<string, string>) => fetch(path, {
      ...init,
      credentials: "same-origin",
      headers: { Accept: "application/json", ...init?.headers, ...headers },
    });
  let response = await send(csrfHeaders);
  if (csrf && response.status === 403) {
    response = await send(await authApi.refreshCsrfHeaders());
  }
  if (response.status === 401 && typeof window !== "undefined") window.location.replace("/");
  if (!response.ok) {
    let detail = `Request failed (${response.status})`;
    try {
      const body = await response.json() as { detail?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
    } catch { /* Keep the HTTP status as the useful fallback. */ }
    throw new ArchiveApiError(response.status, detail);
  }
  return response.json() as Promise<T>;
}

export class ArchiveApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = "ArchiveApiError";
  }
}

export function mediaStoryboardUrl(handle: string): string {
  return `/api/media/${encodeURIComponent(handle)}/storyboard`;
}

export const archiveApi = {
  browseArchive: (params: URLSearchParams, signal?: AbortSignal) => request<ArchiveListing>(`/api/archive?${params.toString()}`, { signal }),
  health: () => request<{ status: string; digup_cli_available: boolean; models_available: boolean; search_service_running: boolean; index_job_state: string }>("/api/health"),
  engineStatus: () => request<EngineStatus>("/api/engine/status"),
  prewarm: () => request<EnginePrewarm>("/api/engine/prewarm", { method: "POST" }, true),
  reloadSearch: () => request<EngineReload>("/api/engine/reload", { method: "POST" }, true),
  search: (
    query: string,
    mode: SearchMode,
    scope: SearchScope = "archive",
    kinds: SearchKind[] | null = null,
    limit = 100,
    prefixLast = false,
    signal?: AbortSignal,
    personFilters?: PersonSearchFilters,
    projectSlug?: string | null,
  ) => {
    const trimmedProject = projectSlug?.trim() || null;
    const baseBody = { query, mode, scope, kinds, limit, prefix_last: prefixLast };
    const payload = {
      ...baseBody,
      ...(personFilters ?? {}),
      ...(trimmedProject ? { project_slug: trimmedProject } : {}),
    };
    return request<SearchResponse>("/api/search", {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  },
  findSimilar: (
    handle: string,
    limit?: number,
    kinds?: DigUpKind[] | null,
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams();
    if (limit != null) params.set("limit", String(limit));
    if (kinds?.length) {
      for (const kind of kinds) params.append("kinds", kind);
    }
    const qs = params.toString();
    return request<SimilarSearchResponse>(
      `/api/media/${encodeURIComponent(handle)}/similar${qs ? `?${qs}` : ""}`,
      { signal },
    );
  },
  indexingStatus: () => request<IndexingStatus>("/api/indexing/status"),
  startIndexing: () => request<IndexingStatus>("/api/indexing/sync", { method: "POST" }, true),
  stopIndexing: () => request<IndexingStatus>("/api/indexing/stop", { method: "POST" }, true),
  setBackfill: (enabled: boolean) => request<IndexingStatus>("/api/indexing/backfill", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
  }, true),
  mediaMetadata: (handle: string) => request<MediaMetadata>(`/api/media/${encodeURIComponent(handle)}`),
  imageMetadata: (handle: string) => request<ImageMetadata>(`/api/media/${encodeURIComponent(handle)}/image-metadata`),
  mediaFaces: (handle: string) => request<{ faces: FaceOverlayItem[]; warning?: string }>(
    `/api/media/${encodeURIComponent(handle)}/faces`,
  ),
  rejectPersonMatch: (handle: string, personId: string) => request<{ rejected: boolean; count: number }>(
    `/api/media/${encodeURIComponent(handle)}/faces/${encodeURIComponent(personId)}/reject`,
    { method: "POST" },
    true,
  ),
  mediaStreamUrl: (handle: string) => `/api/media/${encodeURIComponent(handle)}/stream`,
  mediaStoryboardUrl,
  openLocal: (handle: string) => request<{ opened: boolean }>(
    `/api/media/${encodeURIComponent(handle)}/open-local`,
    { method: "POST" },
    true,
  ),
  uploadFile: ({
    folder,
    relativePath,
    file,
    triggerIndex = false,
  }: {
    folder: string;
    relativePath: string;
    file: File;
    triggerIndex?: boolean;
  }) => {
    const params = new URLSearchParams({
      relative_path: relativePath,
      folder,
      trigger_index: triggerIndex ? "true" : "false",
    });
    return request<{
      uploaded: boolean;
      target_folder: string;
      filename: string;
      size: number;
      indexing_triggered: boolean;
    }>(
      `/api/archive/upload?${params.toString()}`,
      {
        method: "POST",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file,
      },
      true,
    );
  },
};
