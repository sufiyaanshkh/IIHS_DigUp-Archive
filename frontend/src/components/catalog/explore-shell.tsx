"use client";

import dynamic from "next/dynamic";
import Image from "next/image";
import Link from "next/link";
import {
  CalendarRange,
  ChevronDown,
  ChevronUp,
  Compass,
  FileText,
  FolderKanban,
  HardDrive,
  Image as ImageIcon,
  MapPin,
  RefreshCw,
  Search,
  Settings,
  Users,
  Video,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArchiveSectionNav } from "@/components/archive/archive-section-nav";
import { SessionActions } from "@/components/auth/session-actions";
import { Button } from "@/components/ui/button";
import { archiveApi } from "@/lib/archive-api";
import { toArchiveResult } from "@/lib/archive-types";
import {
  CatalogApiError,
  catalogApi,
  type CatalogPlaceGroup,
  type CatalogTimelineFolder,
  type CatalogTimelineMonth,
  type CatalogTimelineYear,
} from "@/lib/catalog-api";
import { facesApi } from "@/lib/faces-api";
import type { AuthenticatedUser } from "@/lib/server-session";

const ArchiveHairline = dynamic(
  () => import("@/components/ui/archive-hairline").then((mod) => mod.ArchiveHairline),
);

type ExploreTab = "timeline" | "places";

function formatStorageGb(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(2)} TB`;
  return `${value.toFixed(1)} GB`;
}

function formatYearRange(years: string[]): string | null {
  const numeric = years
    .filter((y) => /^\d{4}$/.test(y))
    .map((y) => Number(y))
    .sort((a, b) => a - b);
  if (!numeric.length) return null;
  if (numeric.length === 1) return String(numeric[0]);
  return `${numeric[0]}–${numeric[numeric.length - 1]}`;
}

function yearAnchorId(year: string): string {
  return `timeline-year-${year.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
}

export function ExploreShell({
  user,
  embedded = false,
  initialTab = "timeline",
}: {
  user: AuthenticatedUser;
  embedded?: boolean;
  initialTab?: ExploreTab;
}) {
  const canEdit = ["SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR"].includes(user.role);
  const canManageUsers = user.role === "SUPER_ADMIN" || user.role === "ADMIN";
  const canSearchPeople = ["SUPER_ADMIN", "ADMIN", "REVIEWER"].includes(user.role);

  const [activeTabState, setActiveTabState] = useState<ExploreTab>(initialTab);
  const activeTab: ExploreTab = embedded ? initialTab : activeTabState;
  const [timelineProject, setTimelineProject] = useState("");
  const [placesSearch, setPlacesSearch] = useState("");
  const [placesYear, setPlacesYear] = useState("all");
  const [expandedCities, setExpandedCities] = useState<Set<string>>(() => new Set());

  const faceStatus = useQuery({
    queryKey: ["face-search-status"],
    queryFn: facesApi.status,
    enabled: !embedded && canSearchPeople,
    retry: false,
  });
  const facesEnabled = canSearchPeople && faceStatus.data?.enabled === true;

  const trimmedTimelineProject = timelineProject.trim();
  const timelineQuery = useQuery({
    queryKey: ["catalog-timeline", trimmedTimelineProject],
    queryFn: () =>
      catalogApi.timeline({
        project: trimmedTimelineProject || undefined,
      }),
    retry: false,
  });

  const placesQuery = useQuery({
    queryKey: ["catalog-places", placesYear],
    queryFn: () =>
      catalogApi.places({
        year: placesYear !== "all" ? placesYear : undefined,
      }),
    retry: false,
  });

  const years = useMemo(() => timelineQuery.data?.years ?? [], [timelineQuery.data]);
  const places = useMemo(() => placesQuery.data?.places ?? [], [placesQuery.data]);

  const availableYears = useMemo(() => {
    const set = new Set<string>();
    for (const bucket of years) {
      if (/^\d{4}$/.test(bucket.year)) set.add(bucket.year);
    }
    for (const place of places) {
      for (const year of place.years ?? []) {
        if (/^\d{4}$/.test(year)) set.add(year);
      }
    }
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [years, places]);

  const filteredPlaces = useMemo(() => {
    const needle = placesSearch.trim().toLowerCase();
    if (!needle) return places;
    return places.filter((place) => {
      const haystack = [
        place.city,
        place.slug,
        ...(place.projects ?? []),
        ...(place.years ?? []),
        ...place.folders.map((folder) => `${folder.folder_name} ${folder.drive_display_name}`),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [places, placesSearch]);

  const catalogDisabled =
    (timelineQuery.error instanceof CatalogApiError && timelineQuery.error.status === 404)
    || (placesQuery.error instanceof CatalogApiError && placesQuery.error.status === 404);

  const activeError = activeTab === "timeline" ? timelineQuery.error : placesQuery.error;
  const activeLoading = activeTab === "timeline" ? timelineQuery.isLoading : placesQuery.isLoading;

  const isCatalogEmpty =
    !catalogDisabled
    && !timelineQuery.isLoading
    && !timelineQuery.isError
    && !trimmedTimelineProject
    && (timelineQuery.data?.total_folders ?? 0) === 0;

  function toggleCityExpanded(slug: string) {
    setExpandedCities((prev) => {
      const next = new Set(prev);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });
  }

  const bodyContent = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white">
      {catalogDisabled ? (
        <div className="grid flex-1 place-items-center px-6 py-16 text-center">
          <div className="max-w-md">
            <Compass aria-hidden="true" className="mx-auto size-9 text-brick/75" strokeWidth={1.5} />
            <h2 className="mt-4 font-serif text-xl font-normal text-ink">Archive catalog is disabled</h2>
            <p className="mt-2 text-sm leading-6 text-ink/65">
              The Timeline &amp; Places explorer is turned off in this environment. Ask an administrator to enable{" "}
              <code className="font-mono text-xs text-ink">IIHS_CATALOG_ENABLED</code>.
            </p>
          </div>
        </div>
      ) : isCatalogEmpty ? (
        <div className="grid flex-1 place-items-center px-6 py-16 text-center">
          <div className="flex max-w-lg flex-col items-center">
            <ArchiveHairline surface="white" className="w-56" />
            <p className="mt-6 text-xs font-semibold text-brick">IIHS Timeline &amp; Places</p>
            <h2 className="mt-2 font-serif text-2xl font-normal tracking-[-0.02em] text-ink">
              No cataloged years or fieldwork places yet
            </h2>
            <p className="mt-3 text-sm leading-6 text-ink/65">
              Import the IIHS Drive Inventory Excel workbook in the Drive Registry to browse holdings chronologically
              by year and geographically across Indian fieldwork hubs and global cities.
            </p>
            <Link
              href="/drives"
              className="mt-6 inline-flex h-10 items-center justify-center gap-2 rounded-[5px] bg-brick px-4 text-sm font-medium text-white transition-colors hover:bg-brick/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
            >
              <HardDrive aria-hidden="true" className="size-4" />
              Go to Drive Registry to import Excel
            </Link>
          </div>
        </div>
      ) : (
        <>
          {!embedded ? (
            <div
              role="tablist"
              aria-label="Explorer views"
              className="flex shrink-0 items-center gap-2 border-b border-rule-grey/40 bg-white px-4 py-2.5 sm:px-6"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "timeline"}
                onClick={() => setActiveTabState("timeline")}
                className={`inline-flex h-9 items-center gap-2 rounded-[5px] border px-3.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
                  activeTab === "timeline"
                    ? "border-brick bg-brick text-white"
                    : "border-rule-grey/55 bg-sand-light/70 text-ink/80 hover:border-brick/45 hover:bg-warm-sand"
                }`}
              >
                <CalendarRange aria-hidden="true" className="size-4" strokeWidth={1.75} />
                <span>Timeline</span>
                {timelineQuery.data ? (
                  <span
                    className={`font-mono text-xs tabular-nums ${
                      activeTab === "timeline" ? "text-white/85" : "text-ink/55"
                    }`}
                  >
                    {years.length}
                  </span>
                ) : null}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "places"}
                onClick={() => setActiveTabState("places")}
                className={`inline-flex h-9 items-center gap-2 rounded-[5px] border px-3.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
                  activeTab === "places"
                    ? "border-brick bg-brick text-white"
                    : "border-rule-grey/55 bg-sand-light/70 text-ink/80 hover:border-brick/45 hover:bg-warm-sand"
                }`}
              >
                <MapPin aria-hidden="true" className="size-4" strokeWidth={1.75} />
                <span>Places</span>
                {placesQuery.data ? (
                  <span
                    className={`font-mono text-xs tabular-nums ${
                      activeTab === "places" ? "text-white/85" : "text-ink/55"
                    }`}
                  >
                    {placesQuery.data.total_places}
                  </span>
                ) : null}
              </button>
            </div>
          ) : null}

          {activeLoading ? (
            <div role="status" className="grid flex-1 place-items-center py-20 text-sm text-ink/60">
              {activeTab === "timeline" ? "Loading chronological archive…" : "Loading fieldwork places…"}
            </div>
          ) : activeError ? (
            <div role="alert" className="grid flex-1 place-items-center px-6 py-16 text-center">
              <div className="max-w-md">
                <h2 className="font-serif text-xl font-normal text-ink">
                  {activeTab === "timeline" ? "Timeline unavailable" : "Places unavailable"}
                </h2>
                <p className="mt-2 text-sm text-ink/65">
                  {activeError instanceof Error
                    ? activeError.message
                    : "Could not load catalog explorer data."}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  className="mt-4"
                  onClick={() => {
                    if (activeTab === "timeline") void timelineQuery.refetch();
                    else void placesQuery.refetch();
                  }}
                >
                  <RefreshCw aria-hidden="true" className="size-4" />
                  Try again
                </Button>
              </div>
            </div>
          ) : activeTab === "timeline" ? (
            <TimelineTabView
              years={years}
              totalFolders={timelineQuery.data?.total_folders ?? 0}
              totalGb={timelineQuery.data?.total_gb ?? 0}
              projectFilter={timelineProject}
              onProjectFilterChange={setTimelineProject}
            />
          ) : (
            <PlacesTabView
              places={filteredPlaces}
              totalPlaces={places.length}
              unplacedCount={placesQuery.data?.unplaced_folder_count ?? 0}
              searchText={placesSearch}
              onSearchTextChange={setPlacesSearch}
              yearFilter={placesYear}
              onYearFilterChange={setPlacesYear}
              availableYears={availableYears}
              expandedCities={expandedCities}
              onToggleCity={toggleCityExpanded}
            />
          )}
        </>
      )}
    </div>
  );

  if (embedded) {
    return bodyContent;
  }

  return (
    <main className="min-h-dvh bg-warm-sand p-2 sm:p-3">
      <section
        aria-label="IIHS Timeline and Places Explorer"
        className="flex min-h-[calc(100dvh-16px)] w-full flex-col overflow-hidden rounded-xl border border-rule-grey/60 bg-white shadow-[0_12px_40px_rgba(34,34,34,0.09)] sm:min-h-[calc(100dvh-24px)]"
      >
        <header className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-3 border-b border-rule-grey/45 bg-white px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2.5 border-r border-rule-grey/40 pr-4">
              <Image src="/IIHS-logo.svg" alt="IIHS" width={37} height={26} className="h-[24px] w-auto" priority />
              <span className="whitespace-nowrap font-serif text-[15px] font-medium tracking-[-0.015em] text-ink">
                Media Archive
              </span>
            </div>
            <div className="min-w-0">
              <h1 className="truncate font-serif text-lg font-normal leading-tight tracking-[-0.02em] text-ink">
                Timeline &amp; Places
              </h1>
              {timelineQuery.data && timelineQuery.data.total_folders > 0 ? (
                <p className="truncate font-mono text-[11px] tabular-nums text-ink/55">
                  {years.length} {years.length === 1 ? "period" : "periods"} ·{" "}
                  {placesQuery.data?.total_places ?? 0} {(placesQuery.data?.total_places ?? 0) === 1 ? "place" : "places"} ·{" "}
                  {timelineQuery.data.total_folders.toLocaleString()} folders ·{" "}
                  {formatStorageGb(timelineQuery.data.total_gb)}
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/drives"
              className="inline-flex h-10 items-center justify-center gap-2 rounded-[5px] border border-rule-grey/80 bg-white px-3 text-sm font-medium text-ink transition-colors duration-150 hover:border-ink/40 hover:bg-sand-light focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
            >
              <HardDrive aria-hidden="true" className="size-4" />
              Drive Registry
            </Link>

            <div className="ml-1 flex items-center gap-1 border-l border-rule-grey/35 pl-2">
              {canEdit ? (
                <Link
                  href="/settings"
                  aria-label="Settings"
                  title="Settings"
                  className="grid size-10 place-items-center rounded-md text-ink/65 transition-colors hover:bg-sand-deep/50 hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
                >
                  <Settings aria-hidden="true" className="size-[18px]" strokeWidth={1.75} />
                </Link>
              ) : null}
              {canManageUsers ? (
                <Link
                  href="/admin"
                  aria-label="User administration"
                  title="User administration"
                  className="grid size-10 place-items-center rounded-md text-ink/65 transition-colors hover:bg-sand-deep/50 hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
                >
                  <Users aria-hidden="true" className="size-[18px]" strokeWidth={1.75} />
                </Link>
              ) : null}
              <SessionActions />
            </div>
          </div>
        </header>

        <ArchiveSectionNav active="explore" canPeople={facesEnabled} canReview={facesEnabled} />

        {bodyContent}
      </section>
    </main>
  );
}

function TimelineTabView({
  years,
  totalFolders,
  totalGb,
  projectFilter,
  onProjectFilterChange,
}: {
  years: CatalogTimelineYear[];
  totalFolders: number;
  totalGb: number;
  projectFilter: string;
  onProjectFilterChange: (value: string) => void;
}) {
  const [selectedYearKey, setSelectedYearKey] = useState<string | null>(null);
  const [selectedMonthKey, setSelectedMonthKey] = useState<string>("all");

  const selectedBucket = useMemo(() => {
    if (years.length === 0) return null;
    if (selectedYearKey) {
      const match = years.find((bucket) => bucket.year === selectedYearKey);
      if (match) return match;
    }
    return years[0];
  }, [years, selectedYearKey]);

  const maxYearGb = useMemo(() => {
    let maxVal = 0;
    for (const bucket of years) {
      if (Number.isFinite(bucket.total_gb) && bucket.total_gb > maxVal) {
        maxVal = bucket.total_gb;
      }
    }
    return maxVal > 0 ? maxVal : 1;
  }, [years]);

  const months: CatalogTimelineMonth[] = useMemo(
    () => selectedBucket?.months ?? [],
    [selectedBucket],
  );

  const activeMonth = useMemo(() => {
    if (selectedMonthKey === "all") return null;
    return months.find((m) => String(m.month ?? "undated") === selectedMonthKey) ?? null;
  }, [months, selectedMonthKey]);

  const filteredFolders = useMemo(() => {
    if (!selectedBucket) return [];
    if (!activeMonth) return selectedBucket.folders;
    return selectedBucket.folders.filter((folder) => {
      if (activeMonth.month == null) {
        return folder.parsed_month == null;
      }
      return folder.parsed_month === activeMonth.month;
    });
  }, [selectedBucket, activeMonth]);

  const isDatedYear = selectedBucket ? /^\d{4}$/.test(selectedBucket.year) : false;
  const effectiveDateFrom =
    activeMonth?.date_from
    ?? selectedBucket?.date_from
    ?? (isDatedYear && selectedBucket ? `${selectedBucket.year}-01-01` : null);
  const effectiveDateTo =
    activeMonth?.date_to
    ?? selectedBucket?.date_to
    ?? (isDatedYear && selectedBucket ? `${selectedBucket.year}-12-31` : null);

  const onlineSearchQueryText = projectFilter.trim() || selectedBucket?.year || "";
  const onlineMediaQuery = useQuery({
    queryKey: [
      "timeline-online-media",
      selectedBucket?.year ?? "",
      effectiveDateFrom ?? "",
      effectiveDateTo ?? "",
      onlineSearchQueryText,
    ],
    queryFn: ({ signal }) =>
      archiveApi.search(
        onlineSearchQueryText,
        "hybrid",
        "archive",
        null,
        8,
        false,
        signal,
        {
          modified_from: effectiveDateFrom ?? undefined,
          modified_to: effectiveDateTo ?? undefined,
        },
      ),
    enabled: Boolean(effectiveDateFrom && effectiveDateTo && onlineSearchQueryText),
    retry: false,
  });

  const onlineResults = useMemo(
    () => (onlineMediaQuery.data?.hits ?? []).slice(0, 8).map(toArchiveResult),
    [onlineMediaQuery.data],
  );

  const openInSearchHref = useMemo(() => {
    const params = new URLSearchParams();
    if (effectiveDateFrom) params.set("from", effectiveDateFrom);
    if (effectiveDateTo) params.set("to", effectiveDateTo);
    if (projectFilter.trim()) params.set("q", projectFilter.trim());
    const qs = params.toString();
    return qs ? `/archive?${qs}` : "/archive";
  }, [effectiveDateFrom, effectiveDateTo, projectFilter]);

  function handleSelectYear(yearKey: string) {
    setSelectedYearKey(yearKey);
    setSelectedMonthKey("all");
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-rule-grey/40 bg-sand-light/60 px-4 py-3 sm:px-6">
        <label className="relative min-w-[220px] flex-1 max-w-md">
          <span className="sr-only">Filter timeline by project</span>
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink/45"
          />
          <input
            type="search"
            value={projectFilter}
            onChange={(event) => onProjectFilterChange(event.target.value)}
            placeholder="Filter timeline by project name or slug…"
            className="h-9 w-full rounded-[5px] border border-rule-grey/70 bg-white pl-9 pr-3 text-sm text-ink placeholder:text-ink/45 focus-visible:border-brick focus-visible:outline-none"
          />
        </label>

        {projectFilter.trim() ? (
          <button
            type="button"
            onClick={() => onProjectFilterChange("")}
            className="h-9 rounded-[5px] border border-rule-grey/60 bg-white px-3 text-xs font-medium text-brick transition-colors hover:border-brick/50 hover:bg-warm-sand focus-visible:outline-2 focus-visible:outline-brick"
          >
            Clear filter
          </button>
        ) : null}

        <span className="ml-auto font-mono text-xs tabular-nums text-ink/60">
          {totalFolders.toLocaleString()} {totalFolders === 1 ? "folder" : "folders"} · {formatStorageGb(totalGb)}
        </span>
      </div>

      {years.length > 0 ? (
        <nav
          aria-label="Timeline year bar"
          className="shrink-0 overflow-x-auto border-b border-rule-grey/45 bg-warm-sand/85 px-4 py-2.5 sm:px-6"
        >
          <div className="flex items-stretch gap-2">
            {years.map((bucket) => {
              const isSelected = selectedBucket?.year === bucket.year;
              const barPct = Math.max(8, Math.min(100, Math.round((bucket.total_gb / maxYearGb) * 100)));
              return (
                <button
                  key={bucket.year}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => handleSelectYear(bucket.year)}
                  className={`flex min-w-[92px] shrink-0 flex-col justify-between rounded-[5px] border px-2.5 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
                    isSelected
                      ? "border-brick bg-white text-ink ring-1 ring-brick/35"
                      : "border-rule-grey/55 bg-white/80 text-ink/85 hover:border-brick/50 hover:bg-white"
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className={`font-serif text-sm font-medium ${isSelected ? "text-brick" : "text-ink"}`}>
                      {bucket.year}
                    </span>
                    <span className="font-mono text-[10px] tabular-nums text-ink/55">
                      {bucket.folder_count}
                    </span>
                  </div>
                  <span className="mt-0.5 font-mono text-[10px] tabular-nums text-ink/60">
                    {formatStorageGb(bucket.total_gb)}
                  </span>
                  <div className="mt-1.5 flex h-6 items-end rounded-[3px] bg-warm-sand/85 p-0.5">
                    <div
                      className={`w-full rounded-[2px] border transition-[height,background-color,border-color] duration-200 ${
                        isSelected
                          ? "border-brick bg-brick"
                          : "border-rule-grey/50 bg-ink/35"
                      }`}
                      style={{ height: `${barPct}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </nav>
      ) : null}

      <div className="flex-1 overflow-auto bg-sand-light/25 p-4 sm:p-6">
        {!selectedBucket ? (
          <div className="rounded-lg border border-rule-grey/45 bg-white px-6 py-12 text-center">
            <p className="font-serif text-lg font-normal text-ink">No matching timeline entries</p>
            <p className="mt-1 text-sm text-ink/60">
              Try clearing the project filter to view all cataloged years.
            </p>
          </div>
        ) : (
          <div key={selectedBucket.year} id={yearAnchorId(selectedBucket.year)} className="iihs-panel-enter space-y-5">
            {/* Selected Year Header + Month Breakdown */}
            <section
              aria-labelledby={`${yearAnchorId(selectedBucket.year)}-heading`}
              className="overflow-hidden rounded-lg border border-rule-grey/50 bg-white"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-rule-grey/35 bg-sand-light/65 px-4 py-3 sm:px-5">
                <div className="flex flex-wrap items-baseline gap-3">
                  <h2
                    id={`${yearAnchorId(selectedBucket.year)}-heading`}
                    className="font-serif text-2xl font-normal tracking-[-0.02em] text-ink"
                  >
                    {selectedBucket.year}
                  </h2>
                  <span className="font-mono text-xs tabular-nums text-ink/65">
                    {selectedBucket.folder_count} {selectedBucket.folder_count === 1 ? "folder" : "folders"} ·{" "}
                    {selectedBucket.drive_count} {selectedBucket.drive_count === 1 ? "drive" : "drives"}
                  </span>
                </div>
                <span className="rounded border border-rule-grey/45 bg-white px-2.5 py-0.5 font-mono text-xs font-medium tabular-nums text-ink">
                  {formatStorageGb(selectedBucket.total_gb)}
                </span>
              </div>

              {months.length > 0 ? (
                <div
                  role="group"
                  aria-label={`Months in ${selectedBucket.year}`}
                  className="flex flex-wrap items-center gap-1.5 border-b border-rule-grey/30 bg-white px-4 py-2.5 sm:px-5"
                >
                  <button
                    type="button"
                    aria-pressed={selectedMonthKey === "all"}
                    onClick={() => setSelectedMonthKey("all")}
                    className={`inline-flex h-7 items-center gap-1.5 rounded border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
                      selectedMonthKey === "all"
                        ? "border-brick bg-brick text-white"
                        : "border-rule-grey/50 bg-sand-light/70 text-ink/80 hover:border-brick/45 hover:bg-warm-sand"
                    }`}
                  >
                    <span>All months</span>
                    <span
                      className={`font-mono text-[10px] tabular-nums ${
                        selectedMonthKey === "all" ? "text-white/85" : "text-ink/55"
                      }`}
                    >
                      {selectedBucket.folder_count}
                    </span>
                  </button>
                  {months.map((m) => {
                    const key = String(m.month ?? "undated");
                    const active = selectedMonthKey === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSelectedMonthKey(key)}
                        className={`inline-flex h-7 items-center gap-1.5 rounded border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
                          active
                            ? "border-brick bg-brick text-white"
                            : "border-rule-grey/50 bg-white text-ink/80 hover:border-brick/45 hover:bg-warm-sand/70"
                        }`}
                      >
                        <span>{m.label}</span>
                        <span
                          className={`font-mono text-[10px] tabular-nums ${
                            active ? "text-white/85" : "text-ink/55"
                          }`}
                        >
                          {m.folder_count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {selectedBucket.projects.length > 0 || selectedBucket.cities.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5 bg-white px-4 py-2.5 sm:px-5">
                  {selectedBucket.projects.slice(0, 8).map((project) => (
                    <span
                      key={`p-${project}`}
                      className="inline-flex items-center gap-1 rounded border border-rule-grey/45 bg-warm-sand/65 px-2 py-0.5 text-[11px] text-ink/85"
                    >
                      <FolderKanban aria-hidden="true" className="size-3 text-brick/75" />
                      {project}
                    </span>
                  ))}
                  {selectedBucket.cities.slice(0, 8).map((city) => (
                    <span
                      key={`c-${city}`}
                      className="inline-flex items-center gap-1 rounded border border-rule-grey/40 bg-sand-light px-2 py-0.5 text-[11px] text-ink/75"
                    >
                      <MapPin aria-hidden="true" className="size-3 text-ink/50" />
                      {city}
                    </span>
                  ))}
                </div>
              ) : null}
            </section>

            {/* Section 1: Online Indexed Media (DigUp) */}
            <section
              aria-label="Online indexed media for selected period"
              className="overflow-hidden rounded-lg border border-rule-grey/50 bg-white"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-grey/35 bg-sand-light/55 px-4 py-3 sm:px-5">
                <div>
                  <h3 className="font-serif text-base font-normal text-ink">
                    Online Indexed Media (DigUp)
                  </h3>
                  <p className="font-mono text-[11px] tabular-nums text-ink/60">
                    {effectiveDateFrom && effectiveDateTo
                      ? `${effectiveDateFrom} to ${effectiveDateTo}${
                          onlineMediaQuery.data
                            ? ` · ${onlineMediaQuery.data.total.toLocaleString()} indexed ${onlineMediaQuery.data.total === 1 ? "match" : "matches"}`
                            : ""
                        }`
                      : "Undated catalog entries — browse the live archive directly"}
                  </p>
                </div>
                <Link
                  href={openInSearchHref}
                  className="inline-flex h-8 items-center gap-1.5 rounded-[5px] bg-brick px-3 text-xs font-medium text-white transition-colors hover:bg-brick/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
                >
                  <Search aria-hidden="true" className="size-3.5" />
                  <span>{activeMonth && activeMonth.date_from ? `Open ${activeMonth.label} in Search` : "Open year in Search"}</span>
                </Link>
              </div>

              <div className="p-4 sm:p-5">
                {!effectiveDateFrom || !effectiveDateTo ? (
                  <p className="text-xs text-ink/60">
                    Select a dated year or month above to preview live DigUp matches for that time range.
                  </p>
                ) : onlineMediaQuery.isLoading ? (
                  <p role="status" className="text-xs text-ink/60">
                    Searching indexed DigUp media for {selectedBucket.year}…
                  </p>
                ) : onlineMediaQuery.isError ? (
                  <p className="text-xs text-ink/60">
                    Online DigUp preview is currently unavailable. Use &ldquo;Open year in Search&rdquo; to query directly.
                  </p>
                ) : onlineResults.length === 0 ? (
                  <p className="text-xs text-ink/60">
                    No indexed online media matched {effectiveDateFrom} – {effectiveDateTo} yet.
                  </p>
                ) : (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
                    {onlineResults.map((item) => (
                      <Link
                        key={item.id}
                        href={openInSearchHref}
                        className="group block overflow-hidden rounded-md border border-rule-grey/35 bg-sand-light/60 transition-colors hover:border-brick/60 focus-visible:outline-2 focus-visible:outline-brick"
                      >
                        <div className="relative aspect-[4/3] bg-sand-light">
                          {item.preview_url ? (
                            <Image
                              src={item.preview_url}
                              alt={item.name}
                              fill
                              unoptimized
                              sizes="160px"
                              className="object-cover"
                            />
                          ) : (
                            <div className="grid h-full place-items-center text-brick/65">
                              {item.kind === "video" ? (
                                <Video aria-hidden="true" className="size-5" />
                              ) : item.kind === "document" ? (
                                <FileText aria-hidden="true" className="size-5" />
                              ) : (
                                <ImageIcon aria-hidden="true" className="size-5" />
                              )}
                            </div>
                          )}
                        </div>
                        <p title={item.name} className="truncate px-2 py-1.5 text-[11px] font-medium text-ink">
                          {item.name}
                        </p>
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {/* Section 2: Offline Drive Folders */}
            <section
              aria-label="Offline drive folders for selected period"
              className="overflow-hidden rounded-lg border border-rule-grey/50 bg-white"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-grey/35 bg-sand-light/55 px-4 py-3 sm:px-5">
                <div>
                  <h3 className="font-serif text-base font-normal text-ink">Offline Drive Folders</h3>
                  <p className="font-mono text-[11px] tabular-nums text-ink/60">
                    {filteredFolders.length.toLocaleString()}{" "}
                    {filteredFolders.length === 1 ? "folder" : "folders"}
                    {activeMonth ? ` in ${activeMonth.label} ${selectedBucket.year}` : ` in ${selectedBucket.year}`}
                  </p>
                </div>
              </div>

              {filteredFolders.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-ink/60 sm:px-5">
                  No offline drive folders in this month slice.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[680px] border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-rule-grey/45 bg-sand-light/40 text-[11px] font-semibold text-ink/65">
                        <th scope="col" className="px-4 py-2 font-medium">Folder</th>
                        <th scope="col" className="px-4 py-2 font-medium">Drive</th>
                        <th scope="col" className="px-4 py-2 font-medium">Project</th>
                        <th scope="col" className="px-4 py-2 text-right font-medium">Size</th>
                        <th scope="col" className="px-4 py-2 font-medium">Cleanup</th>
                        <th scope="col" className="px-4 py-2 text-right font-medium">Archive</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rule-grey/25">
                      {filteredFolders.map((folder) => (
                        <TimelineFolderRow key={folder.folder_id} folder={folder} />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

function TimelineFolderRow({ folder }: { folder: CatalogTimelineFolder }) {
  const archiveHref = `/archive?q=${encodeURIComponent(folder.folder_name)}`;
  const projectHref = folder.project_slug ? `/projects/${encodeURIComponent(folder.project_slug)}` : null;

  return (
    <tr className="bg-white transition-colors hover:bg-sand-light/40">
      <td className="max-w-[260px] px-4 py-2.5 align-middle">
        <div className="flex flex-wrap items-center gap-1.5">
          <Link
            href={projectHref ?? archiveHref}
            className="truncate font-medium text-ink transition-colors hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
          >
            {folder.folder_name}
          </Link>
          {folder.parsed_city ? (
            <span className="shrink-0 rounded border border-rule-grey/35 bg-sand-light px-1.5 py-0.5 text-[10px] text-ink/75">
              {folder.parsed_city}
            </span>
          ) : null}
        </div>
      </td>
      <td className="px-4 py-2.5 align-middle">
        <span className="inline-flex items-center gap-1 rounded border border-rule-grey/40 bg-sand-light/80 px-1.5 py-0.5 font-mono text-[11px] text-ink/80">
          <HardDrive aria-hidden="true" className="size-3 text-brick/70" />
          {folder.drive_display_name || folder.sheet_name}
        </span>
      </td>
      <td className="px-4 py-2.5 align-middle">
        {folder.project_name && projectHref ? (
          <Link
            href={projectHref}
            className="inline-flex items-center gap-1 rounded border border-rule-grey/45 bg-warm-sand/65 px-2 py-0.5 text-[11px] text-ink transition-colors hover:border-brick/50 hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
          >
            <FolderKanban aria-hidden="true" className="size-3 text-brick/75" />
            <span className="truncate max-w-[160px]">{folder.project_name}</span>
          </Link>
        ) : (
          <span className="text-xs text-ink/45">—</span>
        )}
      </td>
      <td className="px-4 py-2.5 text-right align-middle font-mono text-xs tabular-nums text-ink/80">
        {formatStorageGb(folder.effective_size_gb)}
      </td>
      <td className="px-4 py-2.5 align-middle">
        {folder.cleanup_status ? (
          <span className="rounded border border-rule-grey/40 bg-white px-2 py-0.5 text-[11px] text-ink/80">
            {folder.cleanup_status}
          </span>
        ) : (
          <span className="text-xs text-ink/45">—</span>
        )}
      </td>
      <td className="px-4 py-2.5 text-right align-middle">
        <Link
          href={archiveHref}
          className="text-xs font-medium text-brick underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-brick"
        >
          Search
        </Link>
      </td>
    </tr>
  );
}

function PlacesTabView({
  places,
  totalPlaces,
  unplacedCount,
  searchText,
  onSearchTextChange,
  yearFilter,
  onYearFilterChange,
  availableYears,
  expandedCities,
  onToggleCity,
}: {
  places: CatalogPlaceGroup[];
  totalPlaces: number;
  unplacedCount: number;
  searchText: string;
  onSearchTextChange: (value: string) => void;
  yearFilter: string;
  onYearFilterChange: (value: string) => void;
  availableYears: string[];
  expandedCities: Set<string>;
  onToggleCity: (slug: string) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-rule-grey/40 bg-sand-light/60 px-4 py-3 sm:px-6">
        <label className="relative min-w-[220px] flex-1 max-w-md">
          <span className="sr-only">Search cities and fieldwork locations</span>
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink/45"
          />
          <input
            type="search"
            value={searchText}
            onChange={(event) => onSearchTextChange(event.target.value)}
            placeholder="Search cities, fieldwork hubs, or projects…"
            className="h-9 w-full rounded-[5px] border border-rule-grey/70 bg-white pl-9 pr-3 text-sm text-ink placeholder:text-ink/45 focus-visible:border-brick focus-visible:outline-none"
          />
        </label>

        <label className="flex items-center gap-2 text-xs text-ink/70">
          <span>Year</span>
          <select
            aria-label="Filter places by year"
            value={yearFilter}
            onChange={(event) => onYearFilterChange(event.target.value)}
            className="h-9 rounded-[5px] border border-rule-grey/70 bg-white px-2.5 text-sm text-ink focus-visible:border-brick focus-visible:outline-none"
          >
            <option value="all">All years</option>
            {availableYears.map((year) => (
              <option key={year} value={year}>
                {year}
              </option>
            ))}
          </select>
        </label>

        {searchText || yearFilter !== "all" ? (
          <button
            type="button"
            onClick={() => {
              onSearchTextChange("");
              onYearFilterChange("all");
            }}
            className="h-9 rounded-[5px] border border-rule-grey/60 bg-white px-3 text-xs font-medium text-brick transition-colors hover:border-brick/50 hover:bg-warm-sand focus-visible:outline-2 focus-visible:outline-brick"
          >
            Reset filters
          </button>
        ) : null}

        <span className="ml-auto font-mono text-xs tabular-nums text-ink/60">
          Showing {places.length} of {totalPlaces} {totalPlaces === 1 ? "place" : "places"}
          {unplacedCount > 0 ? ` · ${unplacedCount.toLocaleString()} unplaced` : ""}
        </span>
      </div>

      <div className="flex-1 overflow-auto bg-sand-light/25 p-4 sm:p-6">
        {places.length === 0 ? (
          <div className="rounded-lg border border-rule-grey/45 bg-white px-6 py-12 text-center">
            <p className="font-serif text-lg font-normal text-ink">No matching places</p>
            <p className="mt-1 text-sm text-ink/60">
              Try clearing your search term or selecting a different year.
            </p>
          </div>
        ) : (
          <div className="iihs-panel-enter grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {places.map((place) => (
              <PlaceCard
                key={place.slug}
                place={place}
                expanded={expandedCities.has(place.slug)}
                onToggle={() => onToggleCity(place.slug)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function PlaceCard({
  place,
  expanded,
  onToggle,
}: {
  place: CatalogPlaceGroup;
  expanded: boolean;
  onToggle: () => void;
}) {
  const yearRange = formatYearRange(place.years ?? []);

  return (
    <article className="iihs-card flex flex-col justify-between rounded-lg border border-rule-grey/45 bg-white p-4">
      <div>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-serif text-lg font-normal leading-snug tracking-[-0.015em] text-ink">
              {place.city}
            </h2>
            {yearRange ? (
              <p className="mt-0.5 font-mono text-[11px] tabular-nums text-ink/55">{yearRange}</p>
            ) : null}
          </div>
          <span className="shrink-0 rounded border border-rule-grey/45 bg-sand-light/80 px-2 py-0.5 font-mono text-xs font-medium tabular-nums text-ink">
            {formatStorageGb(place.total_gb)}
          </span>
        </div>

        <p className="mt-2 font-mono text-xs tabular-nums text-ink/60">
          {place.folder_count} {place.folder_count === 1 ? "folder" : "folders"} ·{" "}
          {place.drive_count} {place.drive_count === 1 ? "drive" : "drives"}
        </p>

        {place.projects.length > 0 ? (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {place.projects.slice(0, 5).map((project) => (
              <span
                key={project}
                className="rounded border border-rule-grey/45 bg-warm-sand/65 px-1.5 py-0.5 text-[11px] text-ink/80"
              >
                {project}
              </span>
            ))}
          </div>
        ) : null}

        {expanded && place.folders.length > 0 ? (
          <ul className="mt-3 max-h-56 divide-y divide-rule-grey/25 overflow-y-auto rounded border border-rule-grey/35 bg-sand-light/40">
            {place.folders.map((folder) => (
              <li key={folder.folder_id} className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs">
                <div className="min-w-0">
                  <Link
                    href={
                      folder.project_slug
                        ? `/projects/${encodeURIComponent(folder.project_slug)}`
                        : `/archive?q=${encodeURIComponent(folder.folder_name)}`
                    }
                    className="block truncate font-medium text-ink transition-colors hover:text-brick"
                  >
                    {folder.folder_name}
                  </Link>
                  <p className="truncate font-mono text-[10px] text-ink/55">
                    {folder.drive_display_name || folder.sheet_name}
                    {folder.parsed_year ? ` · ${folder.parsed_year}` : ""}
                  </p>
                </div>
                <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink/70">
                  {formatStorageGb(folder.effective_size_gb)}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className="mt-4 flex items-center justify-between gap-2 border-t border-rule-grey/30 pt-3">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggle}
          className="inline-flex items-center gap-1 text-xs font-medium text-ink/75 transition-colors hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
        >
          {expanded ? (
            <>
              <ChevronUp aria-hidden="true" className="size-3.5" />
              Hide folders
            </>
          ) : (
            <>
              <ChevronDown aria-hidden="true" className="size-3.5" />
              Show {place.folders.length} {place.folders.length === 1 ? "folder" : "folders"}
            </>
          )}
        </button>

        <Link
          href={`/archive?q=${encodeURIComponent(place.city)}`}
          className="inline-flex items-center gap-1 rounded-[5px] bg-brick px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-brick/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
        >
          <Search aria-hidden="true" className="size-3" />
          Search in Archive
        </Link>
      </div>
    </article>
  );
}
