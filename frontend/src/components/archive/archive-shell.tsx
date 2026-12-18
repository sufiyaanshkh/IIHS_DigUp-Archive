"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { Archive, FolderKanban, ScanSearch, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArchiveToolbar, type ActiveQueryChip } from "@/components/archive/archive-toolbar";
import { ArchiveFilterBar } from "@/components/archive/archive-filter-bar";
import { useArchiveSelection } from "@/components/archive/use-archive-selection";
import { PreviewPane } from "@/components/archive/preview-pane";
import { ResultsGrid, type ArchiveViewMode } from "@/components/archive/results-grid";
import { StatusBar } from "@/components/archive/status-bar";
import { ArchiveSectionNav } from "@/components/archive/archive-section-nav";
import type { ToastItem } from "@/components/ui/toast-rail";
import { archiveApi, ArchiveApiError } from "@/lib/archive-api";
import { kindsForFilter, resultKinds, toArchiveResult, type ArchiveResult, type ResultFilter, type SearchScope } from "@/lib/archive-types";
import { useSearchStore } from "@/store/search-store";
import type { AuthenticatedUser } from "@/lib/server-session";
import type { SavedFilter } from "@/lib/catalog-api";
import type { ResultStack } from "@/lib/file-stacks";
import { facesApi } from "@/lib/faces-api";
import { parseFaceSearchUrl, personSearchBanner, replaceFaceSearchUrl } from "@/lib/face-search";

const OfflineMatchesStrip = dynamic(
  () => import("@/components/archive/offline-matches-strip").then((mod) => mod.OfflineMatchesStrip),
);
const MediaLightbox = dynamic(
  () => import("@/components/archive/media-lightbox").then((mod) => mod.MediaLightbox),
);
const CompareDialog = dynamic(
  () => import("@/components/archive/compare-dialog").then((mod) => mod.CompareDialog),
);
const SelectionTray = dynamic(
  () => import("@/components/archive/selection-tray").then((mod) => mod.SelectionTray),
);
const CommandPalette = dynamic(
  () => import("@/components/archive/command-palette").then((mod) => mod.CommandPalette),
);
const ToastRail = dynamic(
  () => import("@/components/ui/toast-rail").then((mod) => mod.ToastRail),
);
const ArchiveHairline = dynamic(
  () => import("@/components/ui/archive-hairline").then((mod) => mod.ArchiveHairline),
);
const SplitText = dynamic(
  () => import("@/components/react-bits/SplitText"),
);

const QUICK_START_SEARCHES = [
  "urban fieldwork Bengaluru",
  "whiteboard notes",
  "campus architecture",
  "seminar lecture video",
] as const;

const PREVIEW_WIDTH_STORAGE_KEY = "iihs_preview_width";
const MIN_PREVIEW_WIDTH = 320;
const MAX_PREVIEW_WIDTH = 640;
const DEFAULT_PREVIEW_WIDTH = 420;

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function ArchiveShell({ user }: { user: AuthenticatedUser }) {
  const query = useSearchStore((state) => state.query);
  const mode = useSearchStore((state) => state.mode);
  const naturalPeople = useSearchStore((state) => state.naturalPeople);
  const setQuery = useSearchStore((state) => state.setQuery);
  const setMode = useSearchStore((state) => state.setMode);
  const people = useSearchStore((state) => state.people);
  const excludePeople = useSearchStore((state) => state.excludePeople);
  const peopleMode = useSearchStore((state) => state.peopleMode);
  const setPeople = useSearchStore((state) => state.setPeople);
  const setExcludePeople = useSearchStore((state) => state.setExcludePeople);
  const setPeopleMode = useSearchStore((state) => state.setPeopleMode);
  const queryClient = useQueryClient();

  const [filter, setFilter] = useState<ResultFilter>("all");
  const [scope, setScope] = useState<SearchScope>("archive");
  const [selected, setSelected] = useState<ArchiveResult["id"] | null>(null);
  const [previewOpen, setPreviewOpen] = useState(true);
  const [compactDetails, setCompactDetails] = useState(false);
  const [expandedWeakerKey, setExpandedWeakerKey] = useState<string | null>(null);
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [resultLimit, setResultLimit] = useState(100);
  const [urlStateLoaded, setUrlStateLoaded] = useState(false);

  const [viewMode = "grid", setViewMode] = useState<ArchiveViewMode>("grid");
  const [stackRelated = false, setStackRelated] = useState<boolean>(false);
  const [groupStacksFn, setGroupStacksFn] = useState<((items: ArchiveResult[]) => ResultStack<ArchiveResult>[]) | undefined>(undefined);
  const [projectSlug = "", setProjectSlug] = useState<string>("");
  const [similarSource = null, setSimilarSource] = useState<{ handle: string; name: string } | null>(null);
  const [resultTab = "online", setResultTab] = useState<"online" | "offline">("online");
  const [paletteOpen = false, setPaletteOpen] = useState<boolean>(false);
  const [previewCollapsed = false, setPreviewCollapsed] = useState<boolean>(false);
  const [previewWidth = DEFAULT_PREVIEW_WIDTH, setPreviewWidth] = useState<number>(DEFAULT_PREVIEW_WIDTH);
  const [toastsRaw, setToasts] = useState<ToastItem[]>([]);
  const [dragActive = false, setDragActive] = useState<boolean>(false);
  const [recentQueriesRaw, setRecentQueries] = useState<string[]>([]);

  const resultsRef = useRef<HTMLElement>(null);
  const detailsRef = useRef<HTMLDivElement>(null);
  const previousIndexState = useRef<string | undefined>(undefined);
  const dragDepthRef = useRef(0);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const toastCounterRef = useRef(0);

  const toasts = toastsRaw ?? [];
  const recentQueries = recentQueriesRaw ?? [];
  const canManageArchive = ["SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR"].includes(user.role);
  const canSearchPeople = ["SUPER_ADMIN", "ADMIN", "REVIEWER"].includes(user.role);
  const typedQuery = query.trim();
  const codePrefix = canManageArchive && /^code:/i.test(typedQuery);
  const effectiveScope = scope === "code" || codePrefix ? "code" : "archive";
  const searchQuery = codePrefix ? typedQuery.replace(/^code:\s*/i, "").trim() : typedQuery;
  const activeProjectSlug = effectiveScope === "archive" ? projectSlug.trim() : "";
  const weakerKey = JSON.stringify([typedQuery, mode, effectiveScope, filter, resultLimit, people, excludePeople, peopleMode, activeProjectSlug]);
  const showWeaker = expandedWeakerKey === weakerKey;

  const faceStatus = useQuery({
    queryKey: ["face-search-status"],
    queryFn: facesApi.status,
    enabled: canSearchPeople,
    refetchInterval: (state) => (
      ["queued", "scanning", "paused"].includes(state.state.data?.scan?.state ?? "")
      || ["queued", "running"].includes(state.state.data?.enrollment?.state ?? "")
    ) ? 2_500 : 15_000,
    retry: false,
  });
  const startFaceScan = useMutation({
    mutationFn: () => facesApi.scan({ rescan_all: false }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["face-search-status"] }),
  });
  const stopFaceScan = useMutation({
    mutationFn: () => facesApi.stopScan(),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["face-search-status"] }),
  });
  const facesEnabled = canSearchPeople && faceStatus.data?.enabled === true;
  const activeEnrollment = useQuery({
    queryKey: ["face-active-enrollment"],
    queryFn: facesApi.activeEnrollment,
    enabled: facesEnabled,
    refetchInterval: (state) => ["queued", "running"].includes(state.state.data?.state ?? "") ? 2_500 : 15_000,
    retry: false,
  });
  const mergedFaceStatus = faceStatus.data ? {
    ...faceStatus.data,
    enrollment: activeEnrollment.data ? {
      state: activeEnrollment.data.state,
      done: activeEnrollment.data.progress.done,
      total: activeEnrollment.data.progress.total,
      relative_path: activeEnrollment.data.relative_path,
    } : undefined,
  } : undefined;
  const facePeopleQuery = useQuery({
    queryKey: ["face-search-people"],
    queryFn: facesApi.searchPeople,
    enabled: facesEnabled,
    retry: false,
  });
  const identifiedPeopleQuery = useQuery({
    queryKey: ["face-identified-people"],
    queryFn: facesApi.identifiedPeople,
    enabled: facesEnabled,
    retry: false,
  });
  const facePeople = useMemo(() => facePeopleQuery.data ?? [], [facePeopleQuery.data]);
  const identifiedPeople = identifiedPeopleQuery.data ?? [];
  const faceControlsEnabled = facesEnabled && effectiveScope === "archive";
  const canReviewFaces = faceControlsEnabled
    && ["SUPER_ADMIN", "ADMIN", "REVIEWER"].includes(user.role);
  const activePeople = useMemo(() => (faceControlsEnabled ? people : []), [faceControlsEnabled, people]);
  const activeExcludedPeople = useMemo(() => (faceControlsEnabled ? excludePeople : []), [excludePeople, faceControlsEnabled]);
  const activeNaturalPeople = faceControlsEnabled && naturalPeople && mode === "hybrid";
  const personFilters = activePeople.length || activeExcludedPeople.length || activeNaturalPeople ? {
    people: activePeople,
    people_mode: peopleMode,
    exclude_people: activeExcludedPeople,
    ...(activeNaturalPeople ? { natural_people: true } : {}),
  } : undefined;
  const urlState = useMemo(() => ({ people, excludePeople, peopleMode }), [people, excludePeople, peopleMode]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const state = parseFaceSearchUrl(window.location.search);
    const initialQ = params.get("q");
    const initialProject = params.get("project");
    if (initialQ && initialQ.trim()) {
      setQuery(initialQ.trim());
    }
    setPeople(canSearchPeople ? state.people : []);
    setExcludePeople(canSearchPeople ? state.excludePeople : []);
    setPeopleMode(state.peopleMode);
    const frame = window.requestAnimationFrame(() => {
      if (initialProject && initialProject.trim()) {
        setProjectSlug(initialProject.trim());
      }
      setUrlStateLoaded(true);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [canSearchPeople, setExcludePeople, setPeople, setPeopleMode, setQuery]);

  useEffect(() => {
    if (!urlStateLoaded) return;
    const faceSynced = replaceFaceSearchUrl(window.location.search, urlState);
    const params = new URLSearchParams(faceSynced);
    if (projectSlug.trim()) params.set("project", projectSlug.trim());
    else params.delete("project");
    const next = params.toString();
    const current = window.location.search.replace(/^\?/, "");
    if (next !== current) {
      const suffix = next ? `?${next}` : "";
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${suffix}${window.location.hash}`);
    }
  }, [projectSlug, urlState, urlStateLoaded]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(typedQuery);
      if (typedQuery) {
        setRecentQueries((prev) => [typedQuery, ...(prev ?? []).filter((item) => item !== typedQuery)].slice(0, 6));
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [typedQuery]);

  const health = useQuery({ queryKey: ["archive-health"], queryFn: archiveApi.health, refetchInterval: 10_000 });
  const engine = useQuery({ queryKey: ["archive-engine"], queryFn: archiveApi.engineStatus, enabled: health.data?.digup_cli_available === true, refetchInterval: 30_000, retry: 1 });
  const indexing = useQuery({
    queryKey: ["archive-indexing"], queryFn: archiveApi.indexingStatus,
    enabled: canManageArchive && health.data?.digup_cli_available === true,
    refetchInterval: (state) => ["starting", "scanning", "indexing", "waiting", "stopping"].includes(state.state.data?.state ?? "") ? 1_500 : 15_000,
  });
  const projectsQuery = useQuery({
    queryKey: ["catalog-projects-filter"],
    queryFn: async () => {
      const { catalogApi } = await import("@/lib/catalog-api");
      return catalogApi.projects();
    },
    staleTime: 60_000,
    retry: false,
  });
  const projects = useMemo(() => projectsQuery.data?.projects ?? [], [projectsQuery.data]);

  useEffect(() => {
    const current = indexing.data?.state;
    const previous = previousIndexState.current;
    if (current && ["completed", "failed", "stopped"].includes(current) && ["starting", "scanning", "indexing", "waiting", "stopping"].includes(previous ?? "")) {
      void queryClient.invalidateQueries({ queryKey: ["archive-search"] });
      void queryClient.invalidateQueries({ queryKey: ["archive-engine"] });
    }
    previousIndexState.current = current;
  }, [indexing.data?.state, queryClient]);

  useEffect(() => {
    let frame: number | null = null;
    try {
      const raw = window.localStorage.getItem(PREVIEW_WIDTH_STORAGE_KEY);
      if (raw) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
          const clamped = Math.max(MIN_PREVIEW_WIDTH, Math.min(MAX_PREVIEW_WIDTH, parsed));
          frame = window.requestAnimationFrame(() => setPreviewWidth(clamped));
        }
      }
    } catch {
      // Ignore storage access restrictions.
    }
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(PREVIEW_WIDTH_STORAGE_KEY, String(previewWidth));
    } catch {
      // Ignore storage access restrictions.
    }
  }, [previewWidth]);

  useEffect(() => {
    if (!stackRelated || groupStacksFn) return;
    let active = true;
    void import("@/lib/file-stacks").then((mod) => {
      if (active) setGroupStacksFn(() => mod.groupResultStacks);
    });
    return () => {
      active = false;
    };
  }, [groupStacksFn, stackRelated]);

  function pushToast(toast: Omit<ToastItem, "id">) {
    const id = `toast-${++toastCounterRef.current}`;
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 5_000);
  }

  function dismissToast(id: string) {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }

  const hasExplicitPeople = activePeople.length > 0 || activeExcludedPeople.length > 0;
  const searchEnabled = urlStateLoaded
    && !similarSource
    && (searchQuery.length > 0 && searchQuery.length <= 500 || hasExplicitPeople || Boolean(activeProjectSlug))
    && health.data?.digup_cli_available === true;
  const textSearchEnabled = urlStateLoaded
    && !similarSource
    && searchQuery.length > 0 && searchQuery.length <= 500
    && health.data?.digup_cli_available === true;
  const settled = typedQuery === debouncedQuery;
  const extraQueryKey = [
    ...(personFilters ? [personFilters] : []),
    ...(activeProjectSlug ? [activeProjectSlug] : []),
  ];

  const runSearch = (
    searchMode: "keyword" | "hybrid",
    searchScope: SearchScope,
    kinds: ReturnType<typeof kindsForFilter>,
    prefixLast: boolean,
    signal?: AbortSignal,
  ) => {
    if (activeProjectSlug) {
      return archiveApi.search(searchQuery, searchMode, searchScope, kinds, resultLimit, prefixLast, signal, personFilters, activeProjectSlug);
    }
    if (personFilters) {
      return archiveApi.search(searchQuery, searchMode, searchScope, kinds, resultLimit, prefixLast, signal, personFilters);
    }
    return archiveApi.search(searchQuery, searchMode, searchScope, kinds, resultLimit, prefixLast, signal);
  };

  const prefixAll = useQuery({
    queryKey: ["archive-search", searchQuery, "prefix", effectiveScope, resultLimit, ...extraQueryKey],
    queryFn: ({ signal }) => runSearch("keyword", effectiveScope, null, true, signal),
    enabled: textSearchEnabled,
    retry: false,
  });
  const prefixFiltered = useQuery({
    queryKey: ["archive-search", searchQuery, "prefix", effectiveScope, resultLimit, filter, ...extraQueryKey],
    queryFn: ({ signal }) => runSearch("keyword", "archive", kindsForFilter(filter), true, signal),
    enabled: textSearchEnabled && effectiveScope === "archive" && filter !== "all",
    retry: false,
  });
  const finalAll = useQuery({
    queryKey: ["archive-search", searchQuery, mode, effectiveScope, resultLimit, ...extraQueryKey],
    queryFn: ({ signal }) => runSearch(mode, effectiveScope, null, false, signal),
    enabled: searchEnabled && settled,
    retry: false,
  });
  const finalFiltered = useQuery({
    queryKey: ["archive-search", searchQuery, mode, effectiveScope, resultLimit, filter, ...extraQueryKey],
    queryFn: ({ signal }) => runSearch(mode, "archive", kindsForFilter(filter), false, signal),
    enabled: searchEnabled && settled && effectiveScope === "archive" && filter !== "all",
    retry: false,
  });
  const similarQuery = useQuery({
    queryKey: ["archive-similar", similarSource?.handle ?? "", resultLimit, filter],
    queryFn: ({ signal }) => archiveApi.findSimilar(
      similarSource!.handle,
      resultLimit,
      kindsForFilter(filter),
      signal,
    ),
    enabled: Boolean(similarSource) && health.data?.digup_cli_available === true,
    retry: false,
  });

  const filtered = effectiveScope === "archive" && filter !== "all";
  const prefixSearch = filtered ? prefixFiltered : prefixAll;
  const finalSearch = filtered ? finalFiltered : finalAll;
  const finalShown = settled && (finalSearch.data !== undefined || finalSearch.isError);
  const search = similarSource ? similarQuery : (finalShown ? finalSearch : prefixSearch);
  const allSearch = similarSource
    ? similarQuery
    : (settled && (finalAll.data !== undefined || finalAll.isError) ? finalAll : prefixAll);

  const startIndexing = useMutation({
    mutationFn: archiveApi.startIndexing,
    onSuccess: (status) => {
      queryClient.setQueryData(["archive-indexing"], status);
      void queryClient.invalidateQueries({ queryKey: ["archive-indexing"] });
      pushToast({ tone: "info", title: "Indexing started", detail: "Scanning configured archive sources." });
    },
  });
  const stopIndexing = useMutation({
    mutationFn: archiveApi.stopIndexing,
    onSuccess: (status) => {
      queryClient.setQueryData(["archive-indexing"], status);
      void queryClient.invalidateQueries({ queryKey: ["archive-indexing"] });
      pushToast({ tone: "info", title: "Indexing stopping" });
    },
  });
  const setBackfill = useMutation({
    mutationFn: archiveApi.setBackfill,
    onSuccess: (status) => { queryClient.setQueryData(["archive-indexing"], status); void queryClient.invalidateQueries({ queryKey: ["archive-indexing"] }); },
  });
  const prewarm = useMutation({
    mutationFn: archiveApi.prewarm,
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ["archive-engine"] }); },
  });
  const reloadSearch = useMutation({
    mutationFn: archiveApi.reloadSearch,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["archive-engine"] });
      void queryClient.invalidateQueries({ queryKey: ["archive-indexing"] });
      void queryClient.invalidateQueries({ queryKey: ["archive-search"] });
    },
  });
  const rejectPersonMatch = useMutation({
    mutationFn: ({ handle, personId }: { handle: string; personId: string }) =>
      archiveApi.rejectPersonMatch(handle, personId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["archive-search"] });
      void queryClient.invalidateQueries({ queryKey: ["person-gallery"] });
      void queryClient.invalidateQueries({ queryKey: ["media-faces"] });
    },
  });
  const offlineSearch = useQuery({
    queryKey: ["catalog-offline-search", debouncedQuery, activeProjectSlug],
    queryFn: async () => {
      const { catalogApi } = await import("@/lib/catalog-api");
      return catalogApi.offlineSearch({
        q: debouncedQuery || undefined,
        project: activeProjectSlug || undefined,
        limit: 12,
      });
    },
    enabled: effectiveScope === "archive" && !similarSource && (debouncedQuery.trim().length >= 2 || Boolean(activeProjectSlug)),
    retry: false,
  });
  const savedFiltersQuery = useQuery({
    queryKey: ["catalog-saved-filters"],
    queryFn: async () => {
      const { catalogApi } = await import("@/lib/catalog-api");
      return catalogApi.savedFilters();
    },
    retry: false,
  });
  const createSavedFilter = useMutation({
    mutationFn: async (name: string) => {
      const { catalogApi } = await import("@/lib/catalog-api");
      return catalogApi.createSavedFilter({
        name,
        query: typedQuery,
        kind: filter,
        people_ids: activePeople,
        project_slug: activeProjectSlug || undefined,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["catalog-saved-filters"] });
      pushToast({ tone: "success", title: "Saved search view" });
    },
  });
  const deleteSavedFilter = useMutation({
    mutationFn: async (id: number) => {
      const { catalogApi } = await import("@/lib/catalog-api");
      return catalogApi.deleteSavedFilter(id);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["catalog-saved-filters"] });
    },
  });

  function applySavedFilter(preset: SavedFilter) {
    setSimilarSource(null);
    setResultTab("online");
    setScope("archive");
    setQuery(preset.query ?? "");
    const validKind = resultKinds.some((entry) => entry.id === preset.kind)
      ? (preset.kind as ResultFilter)
      : "all";
    setFilter(validKind);
    setProjectSlug(preset.project_slug ?? "");
    if (canSearchPeople) {
      setPeople(Array.isArray(preset.people_ids) ? preset.people_ids : []);
      setExcludePeople([]);
    }
  }

  const allStrongResults = allSearch.isError ? [] : allSearch.data?.hits.slice(0, allSearch.data.strong) ?? [];
  const allShownResults = useMemo(() => search.data?.hits.map(toArchiveResult) ?? [], [search.data]);
  const strongCount = Math.min(search.data?.strong ?? 0, allShownResults.length);
  const weakerCount = allShownResults.length - strongCount;
  const results = showWeaker ? allShownResults : allShownResults.slice(0, strongCount);
  const selectedResult = results.find((result) => result.id === selected) ?? results[0];
  const selectedIsPhoto = selectedResult?.kind === "image" || selectedResult?.kind === "screenshot" || selectedResult?.kind === "video";

  const {
    selectedIds,
    selectedItems,
    toggleSelect,
    removeSelected,
    clearSelection,
    lightboxIndex,
    setLightboxIndex,
    openLightboxForResult,
    closeLightbox,
    compareOpen,
    setCompareOpen,
  } = useArchiveSelection(results);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (event.key === "Escape") {
        if (dragActive) {
          event.preventDefault();
          dragDepthRef.current = 0;
          setDragActive(false);
        } else if (paletteOpen) {
          event.preventDefault();
          setPaletteOpen(false);
        } else if (compareOpen) {
          event.preventDefault();
          setCompareOpen(false);
        } else if (lightboxIndex !== null) {
          event.preventDefault();
          closeLightbox();
        }
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || isEditableElement(event.target)) return;
      if (event.key === "]") {
        event.preventDefault();
        setPreviewCollapsed((collapsed) => !collapsed);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [closeLightbox, compareOpen, dragActive, lightboxIndex, paletteOpen, setCompareOpen]);

  const faceOverlay = useQuery({
    queryKey: ["media-faces", selectedResult?.id],
    queryFn: () => archiveApi.mediaFaces(selectedResult!.id),
    enabled: facesEnabled && Boolean(personFilters) && Boolean(selectedResult) && selectedIsPhoto,
    retry: false,
  });
  const metadata = useQuery({
    queryKey: ["archive-media", selectedResult?.id],
    queryFn: () => archiveApi.mediaMetadata(selectedResult!.id),
    enabled: Boolean(selectedResult),
    retry: false,
  });
  const imageMetadata = useQuery({
    queryKey: ["archive-image-metadata", selectedResult?.id],
    queryFn: () => archiveApi.imageMetadata(selectedResult!.id),
    enabled: selectedResult?.kind === "image" || selectedResult?.kind === "screenshot" || selectedResult?.kind === "video",
    retry: false,
  });
  const counts = Object.fromEntries(resultKinds.map(({ id }) => [id,
    id === "all" ? allStrongResults.length : allStrongResults.filter((result) => result.kind === id).length,
  ])) as Record<ResultFilter, number>;
  const searchError = search.error instanceof ArchiveApiError
    ? (search.error.status === 404 ? "Search result expired. Search again." : search.error.message)
    : search.error instanceof Error ? search.error.message : null;
  const countsError = !similarSource && effectiveScope === "archive" && filter !== "all" && allSearch.isError
    ? "Filter counts are unavailable." : null;
  const indexingError = [startIndexing.error, stopIndexing.error, setBackfill.error].find(Boolean);
  const indexingErrorText = indexingError instanceof Error ? indexingError.message : null;
  const engineError = [prewarm.error, reloadSearch.error].find(Boolean);
  const engineReady = health.data?.status === "ok" && health.data.digup_cli_available;
  const indexedFiles = engine.data?.files ?? indexing.data?.roots?.reduce((sum, root) => sum + root.indexed, 0) ?? 0;
  const metadataErrorText = metadata.error instanceof ArchiveApiError
    ? metadata.error.status === 404 ? "This result link has expired. Search again to refresh it." : metadata.error.message
    : metadata.error instanceof Error ? metadata.error.message : null;
  const personSearchNotice = personSearchBanner(search.data ?? {});
  const offlineMatches = offlineSearch.isError ? [] : (offlineSearch.data?.matches ?? []);
  const offlineTotal = offlineSearch.isError ? 0 : (offlineSearch.data?.total ?? 0);
  const activeResultTab = offlineMatches.length > 0 ? resultTab : "online";

  const activeChips = useMemo<ActiveQueryChip[]>(() => {
    const chips: ActiveQueryChip[] = [];
    if (effectiveScope === "code") {
      chips.push({
        label: "Scope: Code",
        onRemove: () => {
          if (/^code:/i.test(query.trim())) setQuery(query.trim().replace(/^code:\s*/i, ""));
          setScope("archive");
        },
      });
    } else if (filter !== "all") {
      const filterLabel = resultKinds.find((entry) => entry.id === filter)?.label ?? filter;
      chips.push({
        label: `Kind: ${filterLabel}`,
        onRemove: () => setFilter("all"),
      });
    }
    if (activeProjectSlug) {
      const projectName = projects.find((entry) => entry.slug === activeProjectSlug)?.name ?? activeProjectSlug;
      chips.push({
        label: `Project: ${projectName}`,
        onRemove: () => setProjectSlug(""),
      });
    }
    if (mode === "keyword" && setMode) {
      chips.push({
        label: "Mode: Keyword",
        onRemove: () => setMode("hybrid"),
      });
    }
    const personNames = new Map(facePeople.map((person) => [person.id, person.display_name]));
    for (const personId of activePeople) {
      chips.push({
        label: `Person: ${personNames.get(personId) ?? personId}`,
        onRemove: () => setPeople(activePeople.filter((id) => id !== personId)),
      });
    }
    for (const personId of activeExcludedPeople) {
      chips.push({
        label: `Exclude: ${personNames.get(personId) ?? personId}`,
        onRemove: () => setExcludePeople(activeExcludedPeople.filter((id) => id !== personId)),
      });
    }
    return chips;
  }, [activeExcludedPeople, activePeople, activeProjectSlug, effectiveScope, facePeople, filter, mode, projects, query, setExcludePeople, setMode, setPeople, setQuery]);

  function handleFindSimilar(result: { id: string; name: string }) {
    closeLightbox();
    setResultTab("online");
    setSelected(null);
    setSimilarSource({ handle: result.id, name: result.name });
  }

  function handleDownloadSelected() {
    if (!selectedItems.length) return;
    for (const item of selectedItems) {
      const href = `/api/media/${encodeURIComponent(item.id)}/download`;
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = item.name;
      anchor.rel = "noopener";
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
    }
    pushToast({
      tone: "success",
      title: `Downloading ${selectedItems.length} ${selectedItems.length === 1 ? "item" : "items"}`,
    });
  }

  async function uploadDroppedFiles(fileList: FileList | File[]) {
    if (!canManageArchive) return;
    const files = Array.from(fileList).filter((file) => file.name && !file.name.startsWith("."));
    if (!files.length) return;
    const folder = `Upload_${new Date().toISOString().slice(0, 10)}`;
    pushToast({
      tone: "info",
      title: `Uploading ${files.length} ${files.length === 1 ? "file" : "files"}…`,
      detail: `Destination: Uploads/${folder}`,
    });
    let uploaded = 0;
    let lastError: string | null = null;
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      try {
        await archiveApi.uploadFile({
          folder,
          relativePath: file.name,
          file,
          triggerIndex: i === files.length - 1,
        });
        uploaded += 1;
      } catch (err) {
        lastError = err instanceof Error ? err.message : "Upload failed.";
      }
    }
    if (uploaded > 0) {
      void queryClient.invalidateQueries({ queryKey: ["archive-indexing"] });
      pushToast({
        tone: "success",
        title: `Uploaded ${uploaded} ${uploaded === 1 ? "file" : "files"}`,
        detail: `Saved to Uploads/${folder}. Indexing queued.`,
      });
    }
    if (lastError) {
      pushToast({ tone: "error", title: "Upload issue", detail: lastError });
    }
  }

  function handleDragEnter(event: DragEvent<HTMLElement>) {
    if (!canManageArchive || !event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragActive(true);
  }

  function handleDragOver(event: DragEvent<HTMLElement>) {
    if (!canManageArchive || !event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }

  function handleDragLeave(event: DragEvent<HTMLElement>) {
    if (!canManageArchive) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    if (!canManageArchive) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    if (event.dataTransfer?.files?.length) {
      void uploadDroppedFiles(event.dataTransfer.files);
    }
  }

  function handleDividerPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = previewWidth;
    const onMove = (moveEvent: PointerEvent) => {
      const delta = startX - moveEvent.clientX;
      setPreviewWidth(Math.max(MIN_PREVIEW_WIDTH, Math.min(MAX_PREVIEW_WIDTH, startWidth + delta)));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  const previewVisible = previewOpen && !previewCollapsed && Boolean(selectedResult) && activeResultTab === "online";
  const palettePeople = useMemo(
    () => facePeople.map((person) => ({ id: person.id, name: person.display_name })),
    [facePeople],
  );
  const peopleFacets = personFilters && search.data?.people_facets?.length
    ? search.data.people_facets
    : identifiedPeople;

  return (
    <main className="bg-sand-deep/55 p-2 sm:p-3">
      <section
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className="relative flex h-[calc(100dvh-16px)] w-full flex-col overflow-hidden rounded-xl border border-rule-grey/50 bg-white shadow-[0_10px_34px_rgba(34,34,34,0.07)] sm:h-[calc(100dvh-24px)]"
        aria-label="IIHS Media Archive search window"
      >
        <input
          ref={uploadInputRef}
          type="file"
          multiple
          className="sr-only"
          aria-label="Upload files to archive"
          onChange={(event) => {
            if (event.target.files?.length) {
              void uploadDroppedFiles(event.target.files);
              event.target.value = "";
            }
          }}
        />
        <ArchiveToolbar
          canManageArchive={canManageArchive}
          canManageUsers={user.role === "SUPER_ADMIN" || user.role === "ADMIN"}
          scope={effectiveScope}
          resultLimit={resultLimit}
          onResultLimitChange={setResultLimit}
          onScopeChange={(value) => {
            if (value === "archive" && /^code:/i.test(query.trim())) setQuery(query.trim().replace(/^code:\s*/i, ""));
            setSimilarSource(null);
            setScope(value);
            setFilter("all");
            setSelected(null);
          }}
          previewOpen={previewOpen && !previewCollapsed}
          onPreviewToggle={() => {
            if (previewCollapsed) {
              setPreviewCollapsed(false);
              setPreviewOpen(true);
            } else {
              setPreviewOpen((open) => !open);
            }
          }}
          compactDetails={Boolean(compactDetails && previewVisible)}
          hasSelection={Boolean(selectedResult)}
          onCompactPreviewToggle={() => {
            if (compactDetails && previewVisible) {
              setCompactDetails(false);
              requestAnimationFrame(() => resultsRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus());
            } else {
              setPreviewCollapsed(false);
              setPreviewOpen(true);
              setCompactDetails(true);
              requestAnimationFrame(() => detailsRef.current?.focus());
            }
          }}
          engine={engine.data}
          engineLoading={engine.isLoading || health.isLoading}
          engineBusy={prewarm.isPending || reloadSearch.isPending}
          engineError={engineError instanceof Error ? engineError.message : null}
          prewarmState={prewarm.data?.encoder}
          onPrewarm={() => prewarm.mutate()}
          onReloadSearch={() => reloadSearch.mutate()}
          indexing={indexing.data}
          indexingLoading={indexing.isLoading}
          indexingError={indexingErrorText}
          onStartIndexing={() => startIndexing.mutate()}
          onStopIndexing={() => stopIndexing.mutate()}
          onBackfillChange={(enabled) => setBackfill.mutate(enabled)}
          indexingBusy={startIndexing.isPending || stopIndexing.isPending || setBackfill.isPending}
          facesEnabled={faceControlsEnabled}
          faceStatus={mergedFaceStatus}
          faceScanBusy={startFaceScan.isPending || stopFaceScan.isPending}
          onStartFaceScan={() => startFaceScan.mutate()}
          onStopFaceScan={() => stopFaceScan.mutate()}
          facePeople={facePeople}
          selectedPeople={people}
          excludedPeople={excludePeople}
          onPeopleChange={setPeople}
          onExcludedPeopleChange={setExcludePeople}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          onOpenCommandPalette={() => setPaletteOpen(true)}
          activeChips={activeChips}
        />
        <ArchiveSectionNav active="search" facesEnabled={canReviewFaces} canPeople={canReviewFaces} canReview={canReviewFaces} />
        {effectiveScope === "code" ? (
          <div className="shrink-0 border-b border-rule-grey/40 bg-sand-light/60 px-4 py-2 text-xs text-ink/75 sm:px-6">
            Searching the separate code index. Configure code folders in Settings and index them separately.
          </div>
        ) : (
          <ArchiveFilterBar
            activeKind={filter}
            counts={counts}
            limit={resultLimit}
            onKindChange={setFilter}
            projects={projects}
            projectSlug={projectSlug}
            onProjectChange={(slug) => {
              setSimilarSource(null);
              setProjectSlug(slug);
              setSelected(null);
            }}
            facesEnabled={faceControlsEnabled}
            peopleFacets={peopleFacets}
            includedPeople={activePeople}
            excludedPeople={activeExcludedPeople}
            peopleMode={peopleMode}
            onTogglePerson={(personId) => {
              setSimilarSource(null);
              if (activePeople.includes(personId)) setPeople(activePeople.filter((id) => id !== personId));
              else if (activePeople.length + activeExcludedPeople.length < 10) {
                setExcludePeople(activeExcludedPeople.filter((id) => id !== personId));
                setPeople([...activePeople, personId]);
              }
            }}
            onExcludePerson={(personId) => {
              setSimilarSource(null);
              if (activeExcludedPeople.includes(personId)) setExcludePeople(activeExcludedPeople.filter((id) => id !== personId));
              else if (activePeople.length + activeExcludedPeople.length < 10) {
                setPeople(activePeople.filter((id) => id !== personId));
                setExcludePeople([...activeExcludedPeople, personId]);
              }
            }}
            onPeopleModeChange={setPeopleMode}
            onClearPeople={() => {
              setPeople([]);
              setExcludePeople([]);
            }}
            stackRelated={stackRelated}
            onStackRelatedChange={setStackRelated}
            savedFilters={savedFiltersQuery.data?.filters ?? []}
            savedFiltersAvailable={!savedFiltersQuery.isError}
            savingFilter={createSavedFilter.isPending}
            deletingFilterId={deleteSavedFilter.isPending ? (deleteSavedFilter.variables ?? null) : null}
            savedFilterError={
              createSavedFilter.error instanceof Error
                ? createSavedFilter.error.message
                : deleteSavedFilter.error instanceof Error
                  ? deleteSavedFilter.error.message
                  : null
            }
            onApplySavedFilter={applySavedFilter}
            onSaveFilter={(name) => createSavedFilter.mutate(name)}
            onDeleteSavedFilter={(id) => deleteSavedFilter.mutate(id)}
          />
        )}
        {faceControlsEnabled && personSearchNotice ? <p role="status" className="shrink-0 border-b border-rule-grey/40 bg-sand-light/60 px-4 py-2 text-xs text-ink/75 sm:px-6">{personSearchNotice}</p> : null}
        {rejectPersonMatch.error instanceof Error ? <p role="alert" className="shrink-0 border-b border-rule-grey/40 bg-brick/[0.06] px-4 py-2 text-xs text-brick sm:px-6">{rejectPersonMatch.error.message}</p> : null}
        {search.data?.warning || (!similarSource && finalShown && searchQuery.length > 0 && mode === "hybrid" && search.data && !search.data.meaning) ? <p role="status" className="shrink-0 border-b border-rule-grey/40 bg-warm-sand/65 px-4 py-2 text-xs text-brick sm:px-6">{search.data?.warning ?? "Meaning search was not used; showing keyword results."}</p> : null}

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <section ref={resultsRef} aria-label="Search results" className={`${compactDetails && previewVisible ? "hidden xl:block" : ""} min-h-0 min-w-0 flex-1 overflow-auto bg-white`}>
            {similarSource ? (
              <div
                role="status"
                aria-label="Similar items search active"
                className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-grey/35 bg-warm-sand/60 px-4 py-2 text-xs sm:px-6"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded border border-brick/40 bg-white px-2.5 py-1 font-medium text-brick">
                    <ScanSearch aria-hidden="true" className="size-3.5 shrink-0" />
                    <span className="truncate">Similar to: {similarSource.name}</span>
                  </span>
                  {similarQuery.data?.derived_terms?.length ? (
                    <span className="hidden truncate font-mono text-[11px] text-ink/60 md:inline">
                      Terms: {similarQuery.data.derived_terms.slice(0, 5).join(", ")}
                    </span>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => setSimilarSource(null)}
                  className="inline-flex h-7 items-center gap-1 rounded border border-rule-grey/55 bg-white px-2.5 text-xs font-medium text-ink transition-colors hover:border-brick hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
                >
                  <X aria-hidden="true" className="size-3.5" />
                  <span>Clear</span>
                </button>
              </div>
            ) : null}

            {effectiveScope === "archive" && !similarSource && offlineMatches.length > 0 ? (
              <div className="flex items-center justify-between gap-2 border-b border-rule-grey/30 bg-sand-light/45 px-4 py-1.5 sm:px-6">
                <div
                  role="tablist"
                  aria-label="Result source"
                  className="inline-flex items-center rounded-md border border-rule-grey/45 bg-white p-0.5"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeResultTab === "online"}
                    onClick={() => setResultTab("online")}
                    className={`rounded-sm px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
                      activeResultTab === "online"
                        ? "bg-warm-sand text-brick"
                        : "text-ink/70 hover:text-ink"
                    }`}
                  >
                    Online (<span className="font-mono tabular-nums">{results.length}</span>)
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeResultTab === "offline"}
                    onClick={() => setResultTab("offline")}
                    className={`rounded-sm px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
                      activeResultTab === "offline"
                        ? "bg-warm-sand text-brick"
                        : "text-ink/70 hover:text-ink"
                    }`}
                  >
                    Offline Drives (<span className="font-mono tabular-nums">{offlineTotal}</span>)
                  </button>
                </div>
                <span className="hidden font-mono text-[11px] tabular-nums text-ink/55 sm:inline">
                  {activeResultTab === "online"
                    ? `${results.length} indexed ${results.length === 1 ? "item" : "items"}`
                    : `${offlineTotal} cataloged drive ${offlineTotal === 1 ? "folder" : "folders"}`}
                </span>
              </div>
            ) : null}

            {activeResultTab === "offline" ? (
              <div className="iihs-panel-enter">
                <OfflineMatchesStrip matches={offlineMatches} total={offlineTotal} />
              </div>
            ) : (
              <div className="iihs-panel-enter">
                {results.length || !weakerCount ? (
                  <ResultsGrid
                    results={results}
                    selectedId={selectedResult?.id ?? ""}
                    viewMode={viewMode}
                    stackRelated={stackRelated}
                    groupStacks={groupStacksFn}
                    selectedIds={selectedIds}
                    onToggleSelect={toggleSelect}
                    onOpenLightbox={openLightboxForResult}
                    onFindSimilar={effectiveScope === "archive" ? handleFindSimilar : undefined}
                    canRejectPersonMatch={canSearchPeople && facesEnabled}
                    onRejectPersonMatch={(result, personId) => rejectPersonMatch.mutate({ handle: result.id, personId })}
                    onSelect={(result) => {
                      setSelected(result.id);
                      setPreviewCollapsed(false);
                      setPreviewOpen(true);
                      setCompactDetails(true);
                      if (window.matchMedia("(max-width: 1279px)").matches) requestAnimationFrame(() => detailsRef.current?.focus());
                    }}
                    onNavigate={(result) => { setSelected(result.id); setPreviewCollapsed(false); setPreviewOpen(true); }}
                    query={similarSource ? similarSource.name : typedQuery}
                    loading={similarSource ? similarQuery.isFetching : (search.isFetching || (settled && finalSearch.isFetching))}
                    error={searchError}
                    showExamples={effectiveScope === "archive" && !similarSource && !activeProjectSlug}
                    onExample={(example) => {
                      setSimilarSource(null);
                      setQuery(example);
                    }}
                    emptyStage={effectiveScope === "archive" && !typedQuery && !hasExplicitPeople && !activeProjectSlug && !similarSource && filter === "all" ? (
                      <>
                        <ArchiveHairline surface="white" className="w-56" />
                        <div className="mt-5">
                          <SplitText
                            text="Search the IIHS Archive"
                            tag="h2"
                            effect="rise"
                            trigger="load"
                            duration={0.5}
                            delay={25}
                            className="font-serif text-2xl text-ink"
                          />
                        </div>
                        <p className="mt-2 max-w-md text-sm leading-6 text-ink/65">
                          Describe an image, document, recording, or words you remember — or jump straight into curated holdings.
                        </p>
                        <div className="mt-4 flex flex-wrap justify-center gap-2">
                          {QUICK_START_SEARCHES.map((suggestion) => (
                            <button
                              key={suggestion}
                              type="button"
                              onClick={() => {
                                setSimilarSource(null);
                                setQuery(suggestion);
                              }}
                              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-rule-grey/45 bg-sand-light/75 px-3 text-xs font-medium text-ink transition-colors hover:border-brick/45 hover:bg-warm-sand focus-visible:outline-2 focus-visible:outline-brick"
                            >
                              <Search aria-hidden="true" className="size-3.5 text-brick" />
                              <span>{suggestion}</span>
                            </button>
                          ))}
                          <Link
                            href="/all-archive"
                            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-rule-grey/45 bg-white px-3 text-xs font-medium text-ink/80 transition-colors hover:border-brick/50 hover:bg-warm-sand/65 hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
                          >
                            <Archive aria-hidden="true" className="size-3.5 text-brick" />
                            <span>Browse Folders</span>
                          </Link>
                          <Link
                            href="/all-archive?tab=projects"
                            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-rule-grey/45 bg-white px-3 text-xs font-medium text-ink/80 transition-colors hover:border-brick/50 hover:bg-warm-sand/65 hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
                          >
                            <FolderKanban aria-hidden="true" className="size-3.5 text-brick" />
                            <span>Projects Atlas</span>
                          </Link>
                        </div>
                      </>
                    ) : undefined}
                  />
                ) : null}
                {weakerCount > 0 && !searchError ? (
                  <button
                    type="button"
                    aria-expanded={showWeaker}
                    onClick={() => setExpandedWeakerKey(showWeaker ? null : weakerKey)}
                    className="mx-4 mb-5 inline-flex h-9 items-center rounded-md border border-rule-grey/50 bg-sand-light/70 px-3 text-xs font-medium text-brick transition-colors hover:border-brick/40 hover:bg-warm-sand focus-visible:outline-2 focus-visible:outline-brick sm:mx-6"
                  >
                    {showWeaker ? "Hide weaker matches" : `Show ${weakerCount} weaker ${weakerCount === 1 ? "match" : "matches"}`}
                  </button>
                ) : null}
              </div>
            )}
          </section>

          {previewVisible && selectedResult ? (
            <>
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize preview pane"
                onPointerDown={handleDividerPointerDown}
                className="hidden w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-transparent transition-colors hover:bg-brick/15 xl:flex"
              >
                <span aria-hidden="true" className="h-8 w-px bg-rule-grey/60" />
              </div>
              <div
                ref={detailsRef}
                role="region"
                aria-label="Selected result details"
                tabIndex={-1}
                style={{ "--preview-w": `${previewWidth}px` } as CSSProperties}
                className={`${compactDetails ? "flex" : "hidden"} min-h-0 w-full flex-col overflow-auto focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brick xl:flex xl:w-[var(--preview-w)] xl:shrink-0`}
              >
                <button
                  type="button"
                  className="min-h-11 border-b border-rule-grey/40 bg-sand-light/70 px-5 text-left text-sm font-medium text-brick transition-colors hover:bg-warm-sand focus-visible:outline-2 focus-visible:outline-brick xl:hidden"
                  onClick={() => {
                    setCompactDetails(false);
                    requestAnimationFrame(() => resultsRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus());
                  }}
                >
                  ← Back to results
                </button>
                <PreviewPane
                  key={selectedResult.id}
                  result={selectedResult}
                  metadata={metadata.data}
                  metadataLoading={metadata.isLoading}
                  metadataError={metadataErrorText}
                  imageMetadata={imageMetadata.data}
                  imageMetadataLoading={imageMetadata.isLoading}
                  imageMetadataError={imageMetadata.error instanceof Error ? imageMetadata.error.message : null}
                  faces={faceOverlay.data?.faces}
                  faceOverlayEnabled={faceControlsEnabled}
                  faceOverlayLoading={faceOverlay.isLoading}
                  faceOverlayError={faceOverlay.error instanceof Error ? faceOverlay.error.message : null}
                  onOpenLightbox={() => openLightboxForResult(selectedResult)}
                  onFindSimilar={effectiveScope === "archive" ? handleFindSimilar : undefined}
                  onClose={() => {
                    setCompactDetails(false);
                    requestAnimationFrame(() => resultsRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus());
                  }}
                />
              </div>
            </>
          ) : null}
        </div>
        <StatusBar resultCount={allShownResults.length} query={similarSource ? similarSource.name : typedQuery} engineReady={Boolean(engineReady)} backendUnavailable={health.isError || (health.isSuccess && !health.data.digup_cli_available)} indexedFiles={indexedFiles} searchError={searchError ?? countsError} />
        {dragActive && canManageArchive ? (
          <div
            role="status"
            aria-label="Drop files to upload"
            className="pointer-events-none absolute inset-3 z-40 flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-brick bg-warm-sand/90 px-6 text-center"
          >
            <p className="font-serif text-xl font-normal tracking-[-0.015em] text-ink">
              Drop files to upload to the archive
            </p>
            <p className="mt-1.5 text-xs text-ink/70">
              Files will be saved to a dated folder in Uploads/ and queued for indexing.
            </p>
          </div>
        ) : null}
      </section>
      <SelectionTray
        count={selectedItems.length}
        onCompare={() => setCompareOpen(true)}
        onDownload={handleDownloadSelected}
        onClear={clearSelection}
      />
      {lightboxIndex !== null && results.length > 0 ? (
        <MediaLightbox
          results={results}
          activeIndex={lightboxIndex}
          onChangeIndex={setLightboxIndex}
          onClose={closeLightbox}
          onFindSimilar={effectiveScope === "archive" ? handleFindSimilar : undefined}
          facesEnabled={faceControlsEnabled}
        />
      ) : null}
      {compareOpen && selectedItems.length > 0 ? (
        <CompareDialog
          results={selectedItems}
          onClose={() => setCompareOpen(false)}
          onRemove={removeSelected}
        />
      ) : null}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        people={palettePeople}
        recentQueries={recentQueries}
        canUpload={canManageArchive}
        canIndex={canManageArchive}
        canPeople={canReviewFaces}
        canReview={canReviewFaces}
        canSettings={canManageArchive}
        canAdmin={user.role === "SUPER_ADMIN" || user.role === "ADMIN"}
        onSelectQuery={(nextQuery) => {
          setSimilarSource(null);
          setQuery(nextQuery);
        }}
        onSelectPerson={faceControlsEnabled ? (personId) => {
          setSimilarSource(null);
          if (!activePeople.includes(personId) && activePeople.length + activeExcludedPeople.length < 10) {
            setExcludePeople(activeExcludedPeople.filter((id) => id !== personId));
            setPeople([...activePeople, personId]);
          }
        } : undefined}
        onSelectKind={(kind) => {
          setScope("archive");
          setFilter(kind as ResultFilter);
        }}
        onOpenUpload={canManageArchive ? () => uploadInputRef.current?.click() : undefined}
        onStartIndexing={canManageArchive ? () => startIndexing.mutate() : undefined}
        onNavigate={(href) => window.location.assign(href)}
      />
      <ToastRail toasts={toasts} onDismiss={dismissToast} />
    </main>
  );
}
