"use client";

import dynamic from "next/dynamic";
import Image from "next/image";
import Link from "next/link";
import { FolderKanban, HardDrive, RefreshCw, Search, Settings, Sparkles, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArchiveSectionNav } from "@/components/archive/archive-section-nav";
import { SessionActions } from "@/components/auth/session-actions";
import { Button } from "@/components/ui/button";
import { CatalogApiError, catalogApi, type CatalogProjectSummary } from "@/lib/catalog-api";
import { facesApi } from "@/lib/faces-api";
import type { AuthenticatedUser } from "@/lib/server-session";

const ArchiveHairline = dynamic(
  () => import("@/components/ui/archive-hairline").then((mod) => mod.ArchiveHairline),
);

function formatStorageGb(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(2)} TB`;
  return `${value.toFixed(1)} GB`;
}

function pctOf(done: number, total: number): number {
  if (!total || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((done / total) * 100)));
}

export function ProjectsShell({
  user,
  embedded = false,
}: {
  user: AuthenticatedUser;
  embedded?: boolean;
}) {
  const canEdit = ["SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR"].includes(user.role);
  const canManageUsers = user.role === "SUPER_ADMIN" || user.role === "ADMIN";
  const canSearchPeople = ["SUPER_ADMIN", "ADMIN", "REVIEWER"].includes(user.role);
  const queryClient = useQueryClient();

  const [searchText, setSearchText] = useState("");
  const [yearFilter, setYearFilter] = useState("all");
  const [cityFilter, setCityFilter] = useState("all");
  const [reclassifyNotice, setReclassifyNotice] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  const faceStatus = useQuery({
    queryKey: ["face-search-status"],
    queryFn: facesApi.status,
    enabled: !embedded && canSearchPeople,
    retry: false,
  });
  const facesEnabled = canSearchPeople && faceStatus.data?.enabled === true;

  const projectsQuery = useQuery({
    queryKey: ["catalog-projects"],
    queryFn: catalogApi.projects,
    retry: false,
  });

  const reclassifyMutation = useMutation({
    mutationFn: catalogApi.reclassify,
    onSuccess: (res) => {
      setReclassifyNotice({
        tone: "ok",
        text: `Re-classified ${res.total_folders.toLocaleString()} folders across ${res.project_count} ${res.project_count === 1 ? "project" : "projects"} (${res.updated_count.toLocaleString()} updated).`,
      });
      void queryClient.invalidateQueries({ queryKey: ["catalog-projects"] });
      void queryClient.invalidateQueries({ queryKey: ["catalog-timeline"] });
      void queryClient.invalidateQueries({ queryKey: ["catalog-places"] });
      void queryClient.invalidateQueries({ queryKey: ["catalog-overview"] });
    },
    onError: (err) => {
      setReclassifyNotice({
        tone: "error",
        text: err instanceof Error ? err.message : "Could not re-classify catalog folders.",
      });
    },
  });

  const projects = useMemo(() => projectsQuery.data?.projects ?? [], [projectsQuery.data]);

  const allYears = useMemo(() => {
    const set = new Set<string>();
    for (const project of projects) {
      for (const year of project.years ?? []) {
        if (year) set.add(String(year));
      }
    }
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [projects]);

  const allCities = useMemo(() => {
    const set = new Set<string>();
    for (const project of projects) {
      for (const city of project.cities ?? []) {
        if (city) set.add(city);
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [projects]);

  const filteredProjects = useMemo(() => {
    const needle = searchText.trim().toLowerCase();
    return projects.filter((project) => {
      if (yearFilter !== "all" && !(project.years ?? []).includes(yearFilter)) return false;
      if (cityFilter !== "all" && !(project.cities ?? []).includes(cityFilter)) return false;
      if (!needle) return true;
      const haystack = [
        project.name,
        project.slug,
        ...(project.cities ?? []),
        ...(project.years ?? []),
        ...(project.drive_names ?? []),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [projects, searchText, yearFilter, cityFilter]);

  const totalGb = useMemo(
    () => projects.reduce((sum, project) => sum + (Number.isFinite(project.total_gb) ? project.total_gb : 0), 0),
    [projects],
  );
  const totalFolders = useMemo(
    () => projects.reduce((sum, project) => sum + project.folder_count, 0),
    [projects],
  );

  const catalogDisabled =
    projectsQuery.error instanceof CatalogApiError && projectsQuery.error.status === 404;

  const isEmpty = !projectsQuery.isLoading && !projectsQuery.isError && !catalogDisabled && projects.length === 0;

  const content = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white">
          {projectsQuery.isLoading ? (
            <div role="status" className="grid flex-1 place-items-center py-20 text-sm text-ink/60">
              Loading IIHS Projects Atlas…
            </div>
          ) : catalogDisabled ? (
            <div className="grid flex-1 place-items-center px-6 py-16 text-center">
              <div className="max-w-md">
                <FolderKanban aria-hidden="true" className="mx-auto size-9 text-brick/75" strokeWidth={1.5} />
                <h2 className="mt-4 font-serif text-xl font-normal text-ink">Archive catalog is disabled</h2>
                <p className="mt-2 text-sm leading-6 text-ink/65">
                  The Projects Atlas is turned off in this environment. Ask an administrator to enable{" "}
                  <code className="font-mono text-xs text-ink">IIHS_CATALOG_ENABLED</code>.
                </p>
              </div>
            </div>
          ) : projectsQuery.isError ? (
            <div role="alert" className="grid flex-1 place-items-center px-6 py-16 text-center">
              <div className="max-w-md">
                <h2 className="font-serif text-xl font-normal text-ink">Projects Atlas unavailable</h2>
                <p className="mt-2 text-sm text-ink/65">
                  {projectsQuery.error instanceof Error
                    ? projectsQuery.error.message
                    : "Could not load the IIHS Projects Atlas."}
                </p>
                <Button type="button" variant="outline" className="mt-4" onClick={() => void projectsQuery.refetch()}>
                  <RefreshCw aria-hidden="true" className="size-4" />
                  Try again
                </Button>
              </div>
            </div>
          ) : isEmpty ? (
            <div className="grid flex-1 place-items-center px-6 py-16 text-center">
              <div className="flex max-w-lg flex-col items-center">
                <ArchiveHairline surface="white" className="w-56" />
                <p className="mt-6 text-xs font-semibold text-brick">IIHS Projects Atlas</p>
                <h2 className="mt-2 font-serif text-2xl font-normal tracking-[-0.02em] text-ink">
                  No offline project holdings yet
                </h2>
                <p className="mt-3 text-sm leading-6 text-ink/65">
                  Import the IIHS Drive Inventory Excel workbook in the Drive Registry to automatically group physical
                  drive holdings by project, city, and year.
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
              <div className="flex flex-wrap items-center gap-3 border-b border-rule-grey/40 bg-sand-light/60 px-4 py-3 sm:px-6">
                <label className="relative min-w-[220px] flex-1 max-w-md">
                  <span className="sr-only">Search projects by name or city</span>
                  <Search
                    aria-hidden="true"
                    className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink/45"
                  />
                  <input
                    type="search"
                    value={searchText}
                    onChange={(event) => setSearchText(event.target.value)}
                    placeholder="Filter by project name, city, or drive…"
                    className="h-9 w-full rounded-[5px] border border-rule-grey/70 bg-white pl-9 pr-3 text-sm text-ink placeholder:text-ink/45 focus-visible:border-brick focus-visible:outline-none"
                  />
                </label>

                <label className="flex items-center gap-2 text-xs text-ink/70">
                  <span>Year</span>
                  <select
                    aria-label="Filter by year"
                    value={yearFilter}
                    onChange={(event) => setYearFilter(event.target.value)}
                    className="h-9 rounded-[5px] border border-rule-grey/70 bg-white px-2.5 text-sm text-ink focus-visible:border-brick focus-visible:outline-none"
                  >
                    <option value="all">All years</option>
                    {allYears.map((year) => (
                      <option key={year} value={year}>
                        {year}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex items-center gap-2 text-xs text-ink/70">
                  <span>City</span>
                  <select
                    aria-label="Filter by city"
                    value={cityFilter}
                    onChange={(event) => setCityFilter(event.target.value)}
                    className="h-9 rounded-[5px] border border-rule-grey/70 bg-white px-2.5 text-sm text-ink focus-visible:border-brick focus-visible:outline-none"
                  >
                    <option value="all">All cities</option>
                    {allCities.map((city) => (
                      <option key={city} value={city}>
                        {city}
                      </option>
                    ))}
                  </select>
                </label>

                {(searchText || yearFilter !== "all" || cityFilter !== "all") ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchText("");
                      setYearFilter("all");
                      setCityFilter("all");
                    }}
                    className="h-9 rounded-[5px] border border-rule-grey/60 bg-white px-3 text-xs font-medium text-brick transition-colors hover:border-brick/50 hover:bg-warm-sand focus-visible:outline-2 focus-visible:outline-brick"
                  >
                    Reset filters
                  </button>
                ) : null}

                <div className="ml-auto flex flex-wrap items-center gap-3">
                  <span className="font-mono text-xs tabular-nums text-ink/60">
                    Showing {filteredProjects.length} of {projects.length}
                  </span>
                  {canEdit ? (
                    <button
                      type="button"
                      disabled={reclassifyMutation.isPending}
                      onClick={() => reclassifyMutation.mutate()}
                      className="inline-flex h-9 items-center gap-1.5 rounded-[5px] border border-rule-grey/70 bg-white px-3 text-xs font-medium text-ink transition-colors hover:border-brick/55 hover:bg-warm-sand hover:text-brick focus-visible:outline-2 focus-visible:outline-brick disabled:cursor-not-allowed disabled:opacity-55"
                    >
                      {reclassifyMutation.isPending ? (
                        <RefreshCw aria-hidden="true" className="size-3.5 animate-spin text-brick" />
                      ) : (
                        <Sparkles aria-hidden="true" className="size-3.5 text-brick" />
                      )}
                      <span>{reclassifyMutation.isPending ? "Re-classifying…" : "Re-classify folders"}</span>
                    </button>
                  ) : null}
                </div>
              </div>

              {reclassifyNotice ? (
                <div
                  role={reclassifyNotice.tone === "error" ? "alert" : "status"}
                  className={`flex items-center justify-between gap-3 border-b px-4 py-2 text-xs sm:px-6 ${
                    reclassifyNotice.tone === "error"
                      ? "border-brick/35 bg-brick/5 text-brick"
                      : "border-rule-grey/35 bg-warm-sand/65 text-ink"
                  }`}
                >
                  <span>{reclassifyNotice.text}</span>
                  <button
                    type="button"
                    onClick={() => setReclassifyNotice(null)}
                    className="shrink-0 font-medium text-brick underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-brick"
                  >
                    Dismiss
                  </button>
                </div>
              ) : null}

              <div className="flex-1 overflow-auto bg-sand-light/25 p-4 sm:p-6">
                {filteredProjects.length === 0 ? (
                  <div className="rounded-lg border border-rule-grey/45 bg-white px-6 py-12 text-center">
                    <p className="font-serif text-lg font-normal text-ink">No matching projects</p>
                    <p className="mt-1 text-sm text-ink/60">
                      Try clearing your search term or selecting a different year or city.
                    </p>
                  </div>
                ) : (
                  <div className="iihs-panel-enter grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {filteredProjects.map((project) => (
                      <ProjectCard key={project.slug} project={project} />
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
    </div>
  );

  if (embedded) {
    return content;
  }

  return (
    <main className="min-h-dvh bg-warm-sand p-2 sm:p-3">
      <section
        aria-label="IIHS Projects Atlas"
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
                Projects Atlas
              </h1>
              {projects.length > 0 ? (
                <p className="truncate font-mono text-[11px] tabular-nums text-ink/55">
                  {projects.length} {projects.length === 1 ? "project" : "projects"} · {totalFolders.toLocaleString()} folders · {formatStorageGb(totalGb)}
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

        <ArchiveSectionNav active="projects" canPeople={facesEnabled} canReview={facesEnabled} />

        {content}
      </section>
    </main>
  );
}

function ProjectCard({ project }: { project: CatalogProjectSummary }) {
  const cleanupPct = pctOf(project.cleanup_complete_folders, project.folder_count);
  const nasPct = pctOf(project.nas_ingested_folders, project.folder_count);
  const detailHref = `/projects/${encodeURIComponent(project.slug)}`;
  const searchHref = `/archive?project=${encodeURIComponent(project.slug)}`;

  return (
    <article className="iihs-card flex flex-col justify-between rounded-lg border border-rule-grey/45 bg-white p-4 hover:bg-sand-light/25">
      <div>
        <div className="flex items-start justify-between gap-3">
          <h2 className="font-serif text-lg font-normal leading-snug tracking-[-0.015em] text-ink">
            <Link
              href={detailHref}
              className="transition-colors hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
            >
              {project.name}
            </Link>
          </h2>
          <span className="shrink-0 rounded border border-rule-grey/45 bg-sand-light/80 px-2 py-0.5 font-mono text-xs font-medium tabular-nums text-ink">
            {formatStorageGb(project.total_gb)}
          </span>
        </div>

        <p className="mt-2 font-mono text-xs tabular-nums text-ink/60">
          {project.drive_count} {project.drive_count === 1 ? "drive" : "drives"} ·{" "}
          {project.folder_count} {project.folder_count === 1 ? "folder" : "folders"}
        </p>

        {(project.years?.length > 0 || project.cities?.length > 0) ? (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {(project.years ?? []).slice(0, 4).map((year) => (
              <span
                key={`y-${year}`}
                className="rounded border border-rule-grey/45 bg-warm-sand/65 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-ink/80"
              >
                {year}
              </span>
            ))}
            {(project.cities ?? []).slice(0, 4).map((city) => (
              <span
                key={`c-${city}`}
                className="rounded border border-rule-grey/45 bg-sand-light px-1.5 py-0.5 text-[11px] text-ink/80"
              >
                {city}
              </span>
            ))}
          </div>
        ) : null}
      </div>

      <div className="mt-4 space-y-2 border-t border-rule-grey/30 pt-3">
        <div>
          <div className="flex items-center justify-between text-[11px] text-ink/65">
            <span>Cleanup</span>
            <span className="font-mono tabular-nums">
              {project.cleanup_complete_folders}/{project.folder_count} ({cleanupPct}%)
            </span>
          </div>
          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-warm-sand">
            <div className="h-full bg-brick transition-[width] duration-200" style={{ width: `${cleanupPct}%` }} />
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between text-[11px] text-ink/65">
            <span>NAS ingest</span>
            <span className="font-mono tabular-nums">
              {project.nas_ingested_folders}/{project.folder_count} ({nasPct}%)
            </span>
          </div>
          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-warm-sand">
            <div className="h-full bg-brick transition-[width] duration-200" style={{ width: `${nasPct}%` }} />
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 pt-2">
          <Link
            href={detailHref}
            className="text-xs font-medium text-ink/75 underline-offset-2 transition-colors hover:text-brick hover:underline focus-visible:outline-2 focus-visible:outline-brick"
          >
            View holdings
          </Link>
          <Link
            href={searchHref}
            className="inline-flex items-center gap-1 rounded-[5px] border border-brick/40 bg-warm-sand/60 px-2.5 py-1 text-xs font-medium text-brick transition-colors hover:bg-brick hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
          >
            <Search aria-hidden="true" className="size-3" />
            Search in project
          </Link>
        </div>
      </div>
    </article>
  );
}
