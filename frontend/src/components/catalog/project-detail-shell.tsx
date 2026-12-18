"use client";

import Image from "next/image";
import Link from "next/link";
import { ArrowLeft, ChevronRight, FileText, FolderKanban, HardDrive, Image as ImageIcon, RefreshCw, Search, Settings, Users, Video } from "lucide-react";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArchiveSectionNav } from "@/components/archive/archive-section-nav";
import { SessionActions } from "@/components/auth/session-actions";
import { Button } from "@/components/ui/button";
import { archiveApi } from "@/lib/archive-api";
import { toArchiveResult } from "@/lib/archive-types";
import { CatalogApiError, catalogApi, type CatalogFolderPatch } from "@/lib/catalog-api";
import { facesApi } from "@/lib/faces-api";
import type { AuthenticatedUser } from "@/lib/server-session";

const CLEANUP_OPTIONS = ["", "Pending", "In Progress", "Done", "Skipped"] as const;
const NAS_INGEST_OPTIONS = ["", "Pending", "In Progress", "Ingested", "Skipped"] as const;

function formatStorageGb(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(2)} TB`;
  return `${value.toFixed(1)} GB`;
}

function normalizeHealth(value: string | null | undefined): "Good" | "OK" | "Critical" | "Dead" | "Unknown" {
  const normalized = (value ?? "").trim().toLowerCase();
  if (normalized === "good" || normalized === "healthy") return "Good";
  if (normalized === "ok" || normalized === "fair" || normalized === "moderate") return "OK";
  if (normalized === "critical" || normalized === "poor" || normalized === "failing") return "Critical";
  if (normalized === "dead" || normalized === "failed" || normalized === "corrupt") return "Dead";
  return "Unknown";
}

function healthBadgeClass(health: string | null | undefined): string {
  const normalized = normalizeHealth(health);
  if (normalized === "Critical" || normalized === "Dead") {
    return "border-brick/45 bg-brick/10 text-brick";
  }
  if (normalized === "OK") {
    return "border-rule-grey/70 bg-warm-sand text-ink";
  }
  if (normalized === "Good") {
    return "border-rule-grey/55 bg-sand-light text-ink";
  }
  return "border-rule-grey/45 bg-white text-ink/60";
}

function isOnNas(value: string | null | undefined): boolean {
  const normalized = (value ?? "").trim().toLowerCase();
  return normalized === "yes" || normalized === "done" || normalized === "true" || normalized === "migrated";
}

export function ProjectDetailShell({ user, slug }: { user: AuthenticatedUser; slug: string }) {
  const canEdit = ["SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR"].includes(user.role);
  const canManageUsers = user.role === "SUPER_ADMIN" || user.role === "ADMIN";
  const canSearchPeople = ["SUPER_ADMIN", "ADMIN", "REVIEWER"].includes(user.role);
  const queryClient = useQueryClient();
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const faceStatus = useQuery({
    queryKey: ["face-search-status"],
    queryFn: facesApi.status,
    enabled: canSearchPeople,
    retry: false,
  });
  const facesEnabled = canSearchPeople && faceStatus.data?.enabled === true;

  const detailQuery = useQuery({
    queryKey: ["catalog-project-detail", slug],
    queryFn: () => catalogApi.projectDetail(slug),
    retry: false,
  });

  const project = detailQuery.data?.project;
  const folders = detailQuery.data?.folders ?? [];

  const onlineMediaQuery = useQuery({
    queryKey: ["project-online-media", project?.slug],
    queryFn: ({ signal }) =>
      archiveApi.search("", "hybrid", "archive", null, 8, false, signal, undefined, project!.slug),
    enabled: Boolean(project?.slug),
    retry: false,
  });

  const onlineResults = (onlineMediaQuery.data?.hits ?? []).slice(0, 8).map(toArchiveResult);

  const updateFolderMutation = useMutation({
    mutationFn: ({ folderId, patch }: { folderId: number; patch: CatalogFolderPatch }) =>
      catalogApi.updateFolder(folderId, patch),
    onSuccess: () => {
      setStatusMessage("Folder status updated.");
      void queryClient.invalidateQueries({ queryKey: ["catalog-project-detail", slug] });
      void queryClient.invalidateQueries({ queryKey: ["catalog-projects"] });
    },
    onError: (err) => {
      setStatusMessage(err instanceof Error ? err.message : "Could not update folder.");
    },
  });

  const notFound =
    detailQuery.error instanceof CatalogApiError && detailQuery.error.status === 404;

  return (
    <main className="min-h-dvh bg-warm-sand p-2 sm:p-3">
      <section
        aria-label={project ? `Project: ${project.name}` : "IIHS Project Detail"}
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
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-sm">
              <Link href="/projects" className="text-ink/65 transition-colors hover:text-brick">
                Projects
              </Link>
              <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-ink/40" />
              <span className="truncate font-serif text-base text-ink">{project?.name ?? slug}</span>
            </nav>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {project ? (
              <Link
                href={`/archive?project=${encodeURIComponent(project.slug)}`}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-[5px] bg-brick px-3.5 text-sm font-medium text-white transition-colors hover:bg-brick/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
              >
                <Search aria-hidden="true" className="size-4" />
                Search in project
              </Link>
            ) : null}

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

        <div className="flex min-h-0 flex-1 flex-col overflow-auto">
          {detailQuery.isLoading ? (
            <div role="status" className="grid flex-1 place-items-center py-20 text-sm text-ink/60">
              Loading project holdings…
            </div>
          ) : notFound ? (
            <div className="grid flex-1 place-items-center px-6 py-16 text-center">
              <div className="max-w-md">
                <FolderKanban aria-hidden="true" className="mx-auto size-9 text-brick/75" strokeWidth={1.5} />
                <h1 className="mt-4 font-serif text-xl font-normal text-ink">Project not found</h1>
                <p className="mt-2 text-sm text-ink/65">
                  No offline drive folders match <span className="font-mono text-xs text-ink">{slug}</span>.
                </p>
                <Link
                  href="/projects"
                  className="mt-5 inline-flex h-9 items-center gap-1.5 rounded-[5px] border border-rule-grey/70 bg-white px-3 text-sm font-medium text-ink transition-colors hover:border-brick/50 hover:bg-sand-light"
                >
                  <ArrowLeft aria-hidden="true" className="size-4" />
                  Back to Projects Atlas
                </Link>
              </div>
            </div>
          ) : detailQuery.isError || !project ? (
            <div role="alert" className="grid flex-1 place-items-center px-6 py-16 text-center">
              <div className="max-w-md">
                <h1 className="font-serif text-xl font-normal text-ink">Could not load project</h1>
                <p className="mt-2 text-sm text-ink/65">
                  {detailQuery.error instanceof Error ? detailQuery.error.message : "Unexpected error."}
                </p>
                <Button type="button" variant="outline" className="mt-4" onClick={() => void detailQuery.refetch()}>
                  <RefreshCw aria-hidden="true" className="size-4" />
                  Try again
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-6 p-4 sm:p-6">
              {/* Project Title & KPI Strip */}
              <div className="rounded-lg border border-rule-grey/45 bg-sand-light/55 p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <p className="text-xs font-semibold text-brick">IIHS Project Holding</p>
                    <h1 className="mt-1 font-serif text-2xl font-normal tracking-[-0.02em] text-ink">
                      {project.name}
                    </h1>
                    {(project.years?.length > 0 || project.cities?.length > 0) ? (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {project.years.map((year) => (
                          <span
                            key={`y-${year}`}
                            className="rounded border border-rule-grey/45 bg-warm-sand px-2 py-0.5 font-mono text-xs tabular-nums text-ink"
                          >
                            {year}
                          </span>
                        ))}
                        {project.cities.map((city) => (
                          <span
                            key={`c-${city}`}
                            className="rounded border border-rule-grey/45 bg-white px-2 py-0.5 text-xs text-ink"
                          >
                            {city}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  <div className="grid grid-cols-3 gap-3 sm:gap-4">
                    <div className="rounded-md border border-rule-grey/40 bg-white px-3.5 py-2.5">
                      <p className="text-[11px] text-ink/60">Total volume</p>
                      <p className="mt-0.5 font-mono text-lg font-medium tabular-nums text-ink">
                        {formatStorageGb(project.total_gb)}
                      </p>
                    </div>
                    <div className="rounded-md border border-rule-grey/40 bg-white px-3.5 py-2.5">
                      <p className="text-[11px] text-ink/60">Physical drives</p>
                      <p className="mt-0.5 font-mono text-lg font-medium tabular-nums text-ink">
                        {project.drive_count}
                      </p>
                    </div>
                    <div className="rounded-md border border-rule-grey/40 bg-white px-3.5 py-2.5">
                      <p className="text-[11px] text-ink/60">Folders</p>
                      <p className="mt-0.5 font-mono text-lg font-medium tabular-nums text-ink">
                        {project.folder_count}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Online Indexed Media Preview */}
              <section aria-label="Online indexed media preview" className="rounded-lg border border-rule-grey/45 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-grey/35 px-4 py-3">
                  <div>
                    <h2 className="font-serif text-base font-normal text-ink">Online Indexed Media Preview</h2>
                    <p className="text-xs text-ink/60">
                      Live matches from the indexed IIHS archive for &ldquo;{project.name}&rdquo;
                    </p>
                  </div>
                  <Link
                    href={`/archive?project=${encodeURIComponent(project.slug)}`}
                    className="text-xs font-medium text-brick underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-brick"
                  >
                    Open full search →
                  </Link>
                </div>

                <div className="p-4">
                  {onlineMediaQuery.isLoading ? (
                    <p role="status" className="text-xs text-ink/55">
                      Checking indexed online media…
                    </p>
                  ) : onlineMediaQuery.isError ? (
                    <p className="text-xs text-ink/60">
                      Online search preview is currently unavailable.
                    </p>
                  ) : onlineResults.length === 0 ? (
                    <p className="text-xs text-ink/60">
                      No indexed online files matched &ldquo;{project.name}&rdquo; yet.
                    </p>
                  ) : (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
                      {onlineResults.map((item) => (
                        <Link
                          key={item.id}
                          href={`/archive?project=${encodeURIComponent(project.slug)}`}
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

              {/* Offline Drive Holdings Table */}
              <section aria-label="Offline drive holdings" className="rounded-lg border border-rule-grey/45 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-grey/35 px-4 py-3">
                  <div>
                    <h2 className="font-serif text-base font-normal text-ink">Offline Drive Holdings</h2>
                    <p className="text-xs text-ink/60">
                      Physical drive folders grouped under {project.name}
                    </p>
                  </div>
                  {statusMessage ? (
                    <span role="status" className="text-xs font-medium text-brick">
                      {statusMessage}
                    </span>
                  ) : null}
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full min-w-[780px] border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-rule-grey/50 bg-sand-light/55 text-[11px] font-semibold text-ink/65">
                        <th scope="col" className="px-4 py-2.5 font-medium">Drive</th>
                        <th scope="col" className="px-4 py-2.5 font-medium">Folder</th>
                        <th scope="col" className="px-4 py-2.5 font-medium">Year / City</th>
                        <th scope="col" className="px-4 py-2.5 text-right font-medium">Size</th>
                        <th scope="col" className="px-4 py-2.5 font-medium">Cleanup</th>
                        <th scope="col" className="px-4 py-2.5 font-medium">NAS Ingest</th>
                        <th scope="col" className="px-4 py-2.5 font-medium">Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rule-grey/30">
                      {folders.map((folder) => {
                        const driveName = folder.drive_display_name || folder.drive_sheet_name;
                        const health = normalizeHealth(folder.drive_health);
                        const onNas = isOnNas(folder.moved_to_nas);
                        return (
                          <tr key={folder.id} className="bg-white hover:bg-sand-light/35">
                            <td className="px-4 py-2.5 align-top">
                              <div className="flex items-center gap-1.5 font-medium text-ink">
                                <HardDrive aria-hidden="true" className="size-3.5 shrink-0 text-brick/75" />
                                <span>{driveName}</span>
                              </div>
                              <div className="mt-1 flex flex-wrap gap-1">
                                <span
                                  className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${healthBadgeClass(folder.drive_health)}`}
                                >
                                  {health}
                                </span>
                                {onNas ? (
                                  <span className="rounded border border-rule-grey/50 bg-warm-sand px-1.5 py-0.5 text-[10px] font-medium text-ink">
                                    NAS
                                  </span>
                                ) : null}
                              </div>
                            </td>
                            <td className="max-w-[240px] px-4 py-2.5 align-top">
                              <p className="break-words font-medium text-ink">{folder.folder_name}</p>
                              {folder.updated_by ? (
                                <p className="mt-0.5 text-[11px] text-ink/55">Updated by {folder.updated_by}</p>
                              ) : null}
                            </td>
                            <td className="px-4 py-2.5 align-top">
                              <div className="flex flex-wrap gap-1">
                                {folder.parsed_year ? (
                                  <span className="rounded border border-rule-grey/45 bg-warm-sand/65 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-ink">
                                    {folder.parsed_year}
                                  </span>
                                ) : null}
                                {folder.parsed_city ? (
                                  <span className="rounded border border-rule-grey/45 bg-sand-light px-1.5 py-0.5 text-[11px] text-ink">
                                    {folder.parsed_city}
                                  </span>
                                ) : null}
                                {!folder.parsed_year && !folder.parsed_city ? (
                                  <span className="text-xs text-ink/40">—</span>
                                ) : null}
                              </div>
                            </td>
                            <td className="px-4 py-2.5 text-right align-top font-mono text-xs tabular-nums text-ink">
                              {formatStorageGb(folder.effective_size_gb)}
                            </td>
                            <td className="px-4 py-2.5 align-top">
                              {canEdit ? (
                                <select
                                  aria-label={`Cleanup status for ${folder.folder_name}`}
                                  value={folder.cleanup_status ?? ""}
                                  disabled={updateFolderMutation.isPending}
                                  onChange={(event) =>
                                    updateFolderMutation.mutate({
                                      folderId: folder.id,
                                      patch: { cleanup_status: event.target.value || null },
                                    })
                                  }
                                  className="h-8 rounded border border-rule-grey/65 bg-white px-2 text-xs text-ink focus-visible:border-brick focus-visible:outline-none"
                                >
                                  {CLEANUP_OPTIONS.map((opt) => (
                                    <option key={opt || "none"} value={opt}>
                                      {opt || "—"}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <span className="text-xs text-ink/75">{folder.cleanup_status || "—"}</span>
                              )}
                            </td>
                            <td className="px-4 py-2.5 align-top">
                              {canEdit ? (
                                <select
                                  aria-label={`NAS ingest status for ${folder.folder_name}`}
                                  value={folder.nas_ingest_status ?? ""}
                                  disabled={updateFolderMutation.isPending}
                                  onChange={(event) =>
                                    updateFolderMutation.mutate({
                                      folderId: folder.id,
                                      patch: { nas_ingest_status: event.target.value || null },
                                    })
                                  }
                                  className="h-8 rounded border border-rule-grey/65 bg-white px-2 text-xs text-ink focus-visible:border-brick focus-visible:outline-none"
                                >
                                  {NAS_INGEST_OPTIONS.map((opt) => (
                                    <option key={opt || "none"} value={opt}>
                                      {opt || "—"}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <span className="text-xs text-ink/75">{folder.nas_ingest_status || "—"}</span>
                              )}
                            </td>
                            <td className="max-w-[220px] px-4 py-2.5 align-top text-xs text-ink/70">
                              {folder.notes || "—"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
