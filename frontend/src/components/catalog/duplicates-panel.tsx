"use client";

import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  RefreshCw,
  Search,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type { CatalogCopyPair, CatalogDuplicateGroup, CatalogDuplicatesResponse } from "@/lib/catalog-api";
import { healthBadgeClass, isFreeFileSyncDone } from "./drives-table";

function formatGb(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(2)} TB`;
  return `${value.toFixed(1)} GB`;
}

export function DuplicatesPanel({
  loading,
  error,
  data,
  onInspectDrive,
  onRetry,
}: {
  loading: boolean;
  error: string | null;
  data: CatalogDuplicatesResponse | undefined;
  onInspectDrive: (driveId: number) => void;
  onRetry: () => void;
}) {
  const [searchText, setSearchText] = useState("");
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  const copyPairs: CatalogCopyPair[] = useMemo(() => data?.drive_copy_pairs ?? [], [data?.drive_copy_pairs]);
  const allGroups: CatalogDuplicateGroup[] = useMemo(() => {
    const groups = data?.folder_duplicates ?? [];
    return [...groups].sort(
      (a, b) =>
        b.reclaimable_gb - a.reclaimable_gb ||
        b.drive_count - a.drive_count ||
        a.display_name.localeCompare(b.display_name),
    );
  }, [data?.folder_duplicates]);

  const filteredGroups = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return allGroups;
    return allGroups.filter((group) => {
      const haystack = [
        group.display_name,
        group.project_name,
        ...group.copies.map((copy) => `${copy.drive_display_name} ${copy.sheet_name} ${copy.folder_name}`),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [allGroups, searchText]);

  if (loading) {
    return (
      <div role="status" className="py-12 text-center text-sm text-ink/60">
        Analysing cross-drive duplicates and copy pairs…
      </div>
    );
  }

  if (error) {
    return (
      <div role="alert" className="rounded-lg border border-brick/40 bg-sand-light/60 px-6 py-10 text-center">
        <p className="font-serif text-lg text-ink">Could not load duplicate analysis</p>
        <p className="mt-1 text-sm text-ink/65">{error}</p>
        <Button type="button" variant="outline" size="small" className="mt-4" onClick={onRetry}>
          <RefreshCw aria-hidden="true" className="size-3.5" />
          Try again
        </Button>
      </div>
    );
  }

  const summary = data?.summary;
  const groupCount = summary?.duplicate_group_count ?? allGroups.length;
  const reclaimableGb = summary?.reclaimable_gb ?? 0;
  const pairCount = summary?.copy_pair_count ?? copyPairs.length;
  const unverifiedCount = summary?.unverified_copy_pairs ?? 0;

  return (
    <div className="space-y-6">
      {/* Compact KPI row */}
      <section aria-label="Duplicates summary" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-rule-grey/45 bg-sand-light/45 p-3.5">
          <p className="text-xs font-medium text-ink/60">Duplicate Folder Groups</p>
          <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">{groupCount}</p>
          <p className="mt-0.5 font-mono text-[11px] tabular-nums text-ink/55">
            {summary?.duplicate_folder_copies ?? 0} total folder copies
          </p>
        </div>

        <div className="rounded-lg border border-rule-grey/45 bg-sand-light/45 p-3.5">
          <p className="text-xs font-medium text-ink/60">Reclaimable Storage</p>
          <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-brick">{formatGb(reclaimableGb)}</p>
          <p className="mt-0.5 font-mono text-[11px] tabular-nums text-ink/55">
            Excluding one master copy per group
          </p>
        </div>

        <div className="rounded-lg border border-rule-grey/45 bg-sand-light/45 p-3.5">
          <p className="text-xs font-medium text-ink/60">Drive Copy-Pairs</p>
          <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">{pairCount}</p>
          <p className="mt-0.5 font-mono text-[11px] tabular-nums text-ink/55">
            Primary ↔ Backup / Copy drives
          </p>
        </div>

        <div className="rounded-lg border border-rule-grey/45 bg-sand-light/45 p-3.5">
          <p className="text-xs font-medium text-ink/60">Unverified Pairs (FreeFileSync = NO)</p>
          <p
            className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
              unverifiedCount > 0 ? "text-brick" : "text-ink"
            }`}
          >
            {unverifiedCount}
          </p>
          <p className="mt-0.5 font-mono text-[11px] tabular-nums text-ink/55">
            {unverifiedCount > 0 ? "Require FreeFileSync verification" : "All detected pairs verified"}
          </p>
        </div>
      </section>

      {/* Drive Copy-Pairs Section */}
      <section aria-label="Drive Copy-Pairs">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="font-serif text-lg font-normal text-ink">Drive Copy-Pairs</h2>
            <p className="text-xs text-ink/60">
              Paired primary and backup/copy drives detected by naming convention or folder overlap.
            </p>
          </div>
          <span className="rounded-full border border-rule-grey/45 bg-sand-light px-2.5 py-0.5 font-mono text-xs tabular-nums text-ink/70">
            {copyPairs.length} {copyPairs.length === 1 ? "pair" : "pairs"}
          </span>
        </div>

        {copyPairs.length === 0 ? (
          <div className="rounded-lg border border-rule-grey/40 bg-sand-light/40 px-6 py-8 text-center">
            <p className="font-serif text-base text-ink">No drive copy-pairs detected</p>
            <p className="mt-1 text-xs text-ink/60">
              Import drives with matching Copy/Backup names or overlapping folders to track backup verification.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {copyPairs.map((pair) => {
              const syncVerified = isFreeFileSyncDone(pair.freefilesync_done);
              return (
                <article
                  key={`${pair.primary_drive_id}-${pair.copy_drive_id}`}
                  className="rounded-lg border border-rule-grey/45 bg-white p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-grey/30 pb-2.5">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink/70">
                      <ArrowLeftRight aria-hidden="true" className="size-3.5 text-brick" />
                      <span>{pair.match_reason}</span>
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium ${
                        syncVerified
                          ? "border-rule-grey/55 bg-sand-light text-ink"
                          : "border-brick/45 bg-brick/10 text-brick"
                      }`}
                    >
                      {syncVerified ? (
                        <Check aria-hidden="true" className="size-3 text-brick" />
                      ) : (
                        <AlertTriangle aria-hidden="true" className="size-3" />
                      )}
                      FreeFileSync: {pair.freefilesync_done || "No"}
                    </span>
                  </div>

                  <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
                    <button
                      type="button"
                      onClick={() => onInspectDrive(pair.primary_drive_id)}
                      className="rounded-md border border-rule-grey/40 bg-sand-light/45 p-2.5 text-left transition-colors hover:border-brick/50 hover:bg-warm-sand/60 focus-visible:outline-2 focus-visible:outline-brick"
                    >
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-ink/55">Primary Drive</p>
                      <p className="mt-0.5 truncate font-medium text-ink">{pair.primary_sheet_name}</p>
                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1.5">
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-medium ${healthBadgeClass(
                            pair.primary_health,
                          )}`}
                        >
                          {pair.primary_health || "Unknown"}
                        </span>
                        <span className="font-mono text-[11px] tabular-nums text-ink/70">
                          {formatGb(pair.primary_utilised_gb)}
                        </span>
                      </div>
                    </button>

                    <div className="flex items-center justify-center text-ink/45" aria-hidden="true">
                      <ArrowLeftRight className="size-4" />
                    </div>

                    <button
                      type="button"
                      onClick={() => onInspectDrive(pair.copy_drive_id)}
                      className="rounded-md border border-rule-grey/40 bg-sand-light/45 p-2.5 text-left transition-colors hover:border-brick/50 hover:bg-warm-sand/60 focus-visible:outline-2 focus-visible:outline-brick"
                    >
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-ink/55">Copy / Backup Drive</p>
                      <p className="mt-0.5 truncate font-medium text-ink">{pair.copy_sheet_name}</p>
                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1.5">
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-medium ${healthBadgeClass(
                            pair.copy_health,
                          )}`}
                        >
                          {pair.copy_health || "Unknown"}
                        </span>
                        <span className="font-mono text-[11px] tabular-nums text-ink/70">
                          {formatGb(pair.copy_utilised_gb)}
                        </span>
                      </div>
                    </button>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-rule-grey/25 pt-2.5 font-mono text-xs tabular-nums text-ink/70">
                    <span>
                      {pair.shared_folder_count} shared {pair.shared_folder_count === 1 ? "folder" : "folders"}
                    </span>
                    <span className="font-semibold text-ink">{formatGb(pair.shared_gb)} shared</span>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Cross-Drive Duplicate Folders Section */}
      <section aria-label="Cross-Drive Duplicate Folders">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-serif text-lg font-normal text-ink">Cross-Drive Duplicate Folders</h2>
            <p className="text-xs text-ink/60">
              Folders present on 2 or more drives, sorted by reclaimable storage descending.
            </p>
          </div>
          <label className="flex h-9 w-full max-w-xs items-center gap-2 rounded-md border border-rule-grey/55 bg-sand-light/80 px-3 transition-colors focus-within:border-brick focus-within:bg-white focus-within:ring-2 focus-within:ring-brick/12">
            <Search aria-hidden="true" className="size-4 shrink-0 text-brick" />
            <input
              aria-label="Search duplicate folders"
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              placeholder="Filter folder, project, or drive…"
              className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink/45"
            />
          </label>
        </div>

        {filteredGroups.length === 0 ? (
          <div className="rounded-lg border border-rule-grey/40 bg-sand-light/40 px-6 py-10 text-center">
            <Copy aria-hidden="true" className="mx-auto size-6 text-ink/45" strokeWidth={1.5} />
            <p className="mt-2 font-serif text-base text-ink">
              {allGroups.length === 0 ? "No cross-drive duplicate folders found" : "No duplicate folders match your search"}
            </p>
            <p className="mt-1 text-xs text-ink/60">
              {allGroups.length === 0
                ? "Every active folder with recorded storage appears on a single drive."
                : "Clear or broaden the search filter to see all duplicate folder groups."}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-rule-grey/35 overflow-hidden rounded-lg border border-rule-grey/45 bg-white">
            {filteredGroups.map((group) => {
              const expanded = Boolean(expandedKeys[group.normalized_name]);
              return (
                <div key={group.normalized_name}>
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-sand-light/45">
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <button
                        type="button"
                        aria-expanded={expanded}
                        aria-label={`${expanded ? "Collapse" : "Expand"} copies of ${group.display_name}`}
                        onClick={() =>
                          setExpandedKeys((prev) => ({
                            ...prev,
                            [group.normalized_name]: !prev[group.normalized_name],
                          }))
                        }
                        className="inline-flex min-w-0 items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-brick"
                      >
                        {expanded ? (
                          <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-brick" />
                        ) : (
                          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-ink/55" />
                        )}
                        <span className="truncate text-sm font-medium text-ink">{group.display_name}</span>
                      </button>
                      {group.project_slug && group.project_name ? (
                        <Link
                          href={`/projects/${encodeURIComponent(group.project_slug)}`}
                          className="shrink-0 rounded border border-brick/35 bg-warm-sand px-2 py-0.5 text-[11px] font-medium text-brick transition-colors hover:border-brick hover:bg-sand-deep/50 focus-visible:outline-2 focus-visible:outline-brick"
                        >
                          {group.project_name}
                        </Link>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-4 font-mono text-xs tabular-nums">
                      <span className="text-ink/65">
                        {group.drive_count} drives · {group.copy_count} copies
                      </span>
                      <span className="font-semibold text-brick">
                        {formatGb(group.reclaimable_gb)} reclaimable
                      </span>
                    </div>
                  </div>

                  {expanded ? (
                    <div className="border-t border-rule-grey/25 bg-sand-light/35 px-4 py-3">
                      <div className="overflow-x-auto rounded border border-rule-grey/40 bg-white">
                        <table className="w-full min-w-[540px] border-collapse text-left text-xs">
                          <thead>
                            <tr className="border-b border-rule-grey/35 bg-sand-light/60 font-semibold text-ink/65">
                              <th className="px-3 py-2">Drive</th>
                              <th className="px-3 py-2">Health</th>
                              <th className="px-3 py-2">Folder Name</th>
                              <th className="px-3 py-2 text-right">Size</th>
                              <th className="px-3 py-2">Cleanup Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-rule-grey/25">
                            {group.copies.map((copy) => (
                              <tr key={`${copy.drive_id}-${copy.folder_id}`} className="hover:bg-sand-light/40">
                                <td className="px-3 py-2">
                                  <button
                                    type="button"
                                    onClick={() => onInspectDrive(copy.drive_id)}
                                    className="font-medium text-ink underline-offset-2 transition-colors hover:text-brick hover:underline focus-visible:outline-2 focus-visible:outline-brick"
                                  >
                                    {copy.drive_display_name || copy.sheet_name}
                                  </button>
                                </td>
                                <td className="px-3 py-2">
                                  <span
                                    className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-medium ${healthBadgeClass(
                                      copy.drive_health,
                                    )}`}
                                  >
                                    {copy.drive_health || "Unknown"}
                                  </span>
                                </td>
                                <td className="px-3 py-2 text-ink/75">{copy.folder_name}</td>
                                <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-ink">
                                  {formatGb(copy.effective_size_gb)}
                                </td>
                                <td className="px-3 py-2 text-ink/70">{copy.cleanup_status || "—"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
