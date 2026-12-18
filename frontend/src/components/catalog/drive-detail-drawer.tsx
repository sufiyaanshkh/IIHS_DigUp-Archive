"use client";

import { AlertTriangle, Check, MapPin, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type {
  CatalogAnomaly,
  CatalogDrivePatch,
  CatalogFolder,
  CatalogFolderPatch,
  CatalogProjectRollup,
} from "@/lib/catalog-api";
import type { DriveWithEquipment } from "./drives-table";

export type ExtendedFolderPatch = CatalogFolderPatch & {
  project_name?: string | null;
  project_slug?: string | null;
};

const HEALTH_OPTIONS = ["Good", "OK", "Critical", "Dead", "Unknown"] as const;
const YES_NO_OPTIONS = ["Yes", "No", "Partial", "In Progress", ""] as const;
const CLEANUP_CYCLE = ["Not Done", "In Progress", "Complete"] as const;

function normalizeCleanup(value: string | null | undefined): (typeof CLEANUP_CYCLE)[number] {
  const normalized = (value ?? "").trim().toLowerCase();
  if (normalized === "complete" || normalized === "done" || normalized === "yes") return "Complete";
  if (normalized === "in progress" || normalized === "partial" || normalized === "wip") return "In Progress";
  return "Not Done";
}

function nextCleanupStatus(value: string | null | undefined): (typeof CLEANUP_CYCLE)[number] {
  const current = normalizeCleanup(value);
  const idx = CLEANUP_CYCLE.indexOf(current);
  return CLEANUP_CYCLE[(idx + 1) % CLEANUP_CYCLE.length];
}

function isNasIngested(value: string | null | undefined): boolean {
  const normalized = (value ?? "").trim().toLowerCase();
  return normalized === "ingested" || normalized === "yes" || normalized === "done";
}

function formatGb(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(2)} TB`;
  return `${value.toFixed(1)} GB`;
}

function formatPct(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${Math.round(value)}%`;
}

export function DriveDetailDrawer({
  driveId,
  canEdit,
  loading,
  error,
  drive,
  folders,
  anomalies,
  projects,
  savingDrive,
  onClose,
  onSaveDrive,
  onUpdateFolder,
}: {
  driveId: number;
  canEdit: boolean;
  loading: boolean;
  error: string | null;
  drive: DriveWithEquipment | null;
  folders: CatalogFolder[];
  anomalies: CatalogAnomaly[];
  projects: CatalogProjectRollup[];
  savingDrive: boolean;
  onClose: () => void;
  onSaveDrive: (patch: CatalogDrivePatch) => void;
  onUpdateFolder: (folderId: number, patch: ExtendedFolderPatch) => void;
}) {
  const [health, setHealth] = useState(drive?.health ?? "");
  const [movedToNas, setMovedToNas] = useState(drive?.moved_to_nas ?? "");
  const [nasLink, setNasLink] = useState(drive?.nas_link ?? "");
  const [freefilesyncDone, setFreefilesyncDone] = useState(drive?.freefilesync_done ?? "");
  const [updatedBy, setUpdatedBy] = useState(drive?.updated_by ?? "");
  const [comments, setComments] = useState(drive?.comments ?? "");
  const [syncedKey, setSyncedKey] = useState<string>("");

  const nextSyncKey = `${driveId}:${drive?.updated_at ?? ""}:${drive?.health ?? ""}:${drive?.moved_to_nas ?? ""}:${drive?.nas_link ?? ""}:${drive?.freefilesync_done ?? ""}:${drive?.updated_by ?? ""}:${drive?.comments ?? ""}`;
  if (drive && syncedKey !== nextSyncKey) {
    setSyncedKey(nextSyncKey);
    setHealth(drive.health ?? "");
    setMovedToNas(drive.moved_to_nas ?? "");
    setNasLink(drive.nas_link ?? "");
    setFreefilesyncDone(drive.freefilesync_done ?? "");
    setUpdatedBy(drive.updated_by ?? "");
    setComments(drive.comments ?? "");
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={drive ? `Drive details for ${drive.display_name || drive.sheet_name}` : "Drive details"}
      className="fixed inset-0 z-50 flex justify-end bg-ink/35"
      onClick={onClose}
    >
      <div
        className="iihs-drawer-enter flex h-full w-full max-w-3xl flex-col border-l border-rule-grey/60 bg-white shadow-[0_12px_40px_rgba(34,34,34,0.18)]"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-4 border-b border-rule-grey/45 bg-sand-light/70 px-5 py-4">
          <div className="min-w-0">
            <p className="font-mono text-xs tabular-nums text-brick">
              {drive?.sheet_name ?? `Drive #${driveId}`} · {drive?.category || "Media Lab"}
            </p>
            <h2 className="mt-0.5 truncate font-serif text-xl font-normal text-ink">
              {drive?.display_name || drive?.sheet_name || "Drive Details"}
            </h2>
            {drive?.equipment_location || drive?.equipment_serial ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-ink/70">
                {drive.equipment_location ? (
                  <span className="inline-flex items-center gap-1 rounded border border-rule-grey/45 bg-white px-2 py-0.5">
                    <MapPin aria-hidden="true" className="size-3 text-brick" />
                    {drive.equipment_location}
                  </span>
                ) : null}
                {drive.equipment_serial ? (
                  <span className="rounded border border-rule-grey/45 bg-white px-2 py-0.5 font-mono text-[11px] tabular-nums">
                    S/N {drive.equipment_serial}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            aria-label="Close drive details"
            onClick={onClose}
            className="grid size-9 shrink-0 place-items-center rounded-md text-ink/65 transition-colors hover:bg-sand-deep/60 hover:text-ink focus-visible:outline-2 focus-visible:outline-brick"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-auto p-5">
          {error ? (
            <div role="alert" className="mb-4 rounded-md border border-brick/40 bg-sand-light p-3 text-sm text-brick">
              {error}
            </div>
          ) : null}

          {drive ? (
            <>
              <div className="grid grid-cols-2 gap-3 rounded-lg border border-rule-grey/40 bg-sand-light/45 p-3.5 sm:grid-cols-4">
                <div>
                  <p className="text-[11px] font-medium text-ink/55">Capacity</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-ink">
                    {formatGb(drive.capacity_gb)}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-medium text-ink/55">Utilized</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-ink">
                    {formatGb(drive.utilised_gb)} ({formatPct(drive.utilisation_pct)})
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-medium text-ink/55">Available</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-ink">
                    {formatGb(drive.available_gb)}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-medium text-ink/55">Format</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-ink">{drive.format || "—"}</p>
                </div>
              </div>

              {anomalies.length > 0 ? (
                <div className="mt-4 rounded-lg border border-brick/35 bg-brick/5 p-3.5">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-brick">
                    <AlertTriangle aria-hidden="true" className="size-3.5" />
                    Detected Checks ({anomalies.length})
                  </p>
                  <ul className="mt-1.5 space-y-1 text-xs text-ink/85">
                    {anomalies.map((item, idx) => (
                      <li key={`${item.code}-${idx}`}>
                        <span className="font-mono text-[11px] text-brick">[{item.code}]</span> {item.message}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {/* Drive Metadata & NAS Link Editor */}
              <section aria-label="Drive metadata" className="mt-5 border-t border-rule-grey/40 pt-5">
                <div className="rounded-lg border border-rule-grey/45 bg-white p-4">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <h3 className="font-serif text-base font-normal text-ink">Registry Metadata &amp; NAS Link</h3>
                  {!canEdit ? (
                    <span className="rounded border border-rule-grey/45 bg-sand-light px-2 py-0.5 text-[11px] text-ink/60">
                      Read-only
                    </span>
                  ) : null}
                </div>

                {canEdit ? (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      onSaveDrive({
                        health: health || null,
                        moved_to_nas: movedToNas || null,
                        nas_link: nasLink.trim() || null,
                        freefilesync_done: freefilesyncDone || null,
                        updated_by: updatedBy.trim() || null,
                        comments: comments.trim() || null,
                      });
                    }}
                    className="grid gap-3 sm:grid-cols-2"
                  >
                    <label className="grid gap-1 text-xs font-medium text-ink/75">
                      Health
                      <select
                        aria-label="Drive health"
                        value={health}
                        onChange={(event) => setHealth(event.target.value)}
                        className="h-9 rounded-md border border-rule-grey/60 bg-white px-2.5 text-sm font-normal text-ink focus-visible:outline-2 focus-visible:outline-brick"
                      >
                        {HEALTH_OPTIONS.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="grid gap-1 text-xs font-medium text-ink/75">
                      Moved to NAS
                      <select
                        aria-label="Moved to NAS"
                        value={movedToNas}
                        onChange={(event) => setMovedToNas(event.target.value)}
                        className="h-9 rounded-md border border-rule-grey/60 bg-white px-2.5 text-sm font-normal text-ink focus-visible:outline-2 focus-visible:outline-brick"
                      >
                        {YES_NO_OPTIONS.map((opt) => (
                          <option key={opt || "empty"} value={opt}>
                            {opt || "Unspecified"}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="grid gap-1 text-xs font-medium text-ink/75">
                      FreeFileSync Done
                      <select
                        aria-label="FreeFileSync done"
                        value={freefilesyncDone}
                        onChange={(event) => setFreefilesyncDone(event.target.value)}
                        className="h-9 rounded-md border border-rule-grey/60 bg-white px-2.5 text-sm font-normal text-ink focus-visible:outline-2 focus-visible:outline-brick"
                      >
                        {YES_NO_OPTIONS.map((opt) => (
                          <option key={opt || "empty"} value={opt}>
                            {opt || "Unspecified"}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="grid gap-1 text-xs font-medium text-ink/75">
                      Updated By
                      <input
                        aria-label="Updated by"
                        value={updatedBy}
                        onChange={(event) => setUpdatedBy(event.target.value)}
                        className="h-9 rounded-md border border-rule-grey/60 bg-white px-2.5 text-sm font-normal text-ink focus-visible:outline-2 focus-visible:outline-brick"
                      />
                    </label>
                    <label className="grid gap-1 text-xs font-medium text-ink/75 sm:col-span-2">
                      NAS Path / Link
                      <input
                        aria-label="NAS link"
                        value={nasLink}
                        onChange={(event) => setNasLink(event.target.value)}
                        placeholder="e.g. //IIHS-NAS/MediaArchive/Lacie-01"
                        className="h-9 rounded-md border border-rule-grey/60 bg-white px-2.5 font-mono text-xs font-normal text-ink focus-visible:outline-2 focus-visible:outline-brick"
                      />
                    </label>
                    <label className="grid gap-1 text-xs font-medium text-ink/75 sm:col-span-2">
                      Notes &amp; Comments
                      <textarea
                        aria-label="Drive comments"
                        rows={2}
                        value={comments}
                        onChange={(event) => setComments(event.target.value)}
                        className="rounded-md border border-rule-grey/60 bg-white px-2.5 py-2 text-sm font-normal text-ink focus-visible:outline-2 focus-visible:outline-brick"
                      />
                    </label>
                    <div className="flex justify-end sm:col-span-2">
                      <Button type="submit" size="small" disabled={savingDrive}>
                        {savingDrive ? "Saving…" : "Save drive changes"}
                      </Button>
                    </div>
                  </form>
                ) : (
                  <dl className="grid gap-3 text-sm sm:grid-cols-2">
                    <div>
                      <dt className="text-xs text-ink/55">Health</dt>
                      <dd className="mt-0.5 font-medium text-ink">{drive.health || "Unknown"}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-ink/55">Moved to NAS</dt>
                      <dd className="mt-0.5 text-ink">{drive.moved_to_nas || "No"}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-ink/55">FreeFileSync Done</dt>
                      <dd className="mt-0.5 text-ink">{drive.freefilesync_done || "No"}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-ink/55">Updated By</dt>
                      <dd className="mt-0.5 text-ink">{drive.updated_by || "—"}</dd>
                    </div>
                    {drive.nas_link ? (
                      <div className="sm:col-span-2">
                        <dt className="text-xs text-ink/55">NAS Link</dt>
                        <dd className="mt-0.5 font-mono text-xs text-ink/85">{drive.nas_link}</dd>
                      </div>
                    ) : null}
                    <div className="sm:col-span-2">
                      <dt className="text-xs text-ink/55">Comments</dt>
                      <dd className="mt-0.5 text-ink/80">{drive.comments || "—"}</dd>
                    </div>
                  </dl>
                )}
                </div>
              </section>

              {/* Folders Table with 1-click Cleanup & NAS Ingest + inline project override */}
              <section aria-label="Drive folders" className="mt-5 border-t border-rule-grey/40 pt-5">
                <div className="mb-2.5 flex items-baseline justify-between gap-2">
                  <h3 className="font-serif text-base font-normal text-ink">
                    Indexed Folders ({folders.length})
                  </h3>
                  {loading ? <span className="text-xs text-ink/55">Loading folders…</span> : null}
                </div>

                {folders.length === 0 && !loading ? (
                  <p className="rounded-lg border border-rule-grey/40 bg-sand-light/40 px-4 py-6 text-center text-sm text-ink/60">
                    No folder rows recorded on this drive sheet.
                  </p>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-rule-grey/45">
                    <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-rule-grey/45 bg-sand-light/65 font-semibold text-ink/65">
                          <th className="px-3 py-2">Folder &amp; Project</th>
                          <th className="px-3 py-2">Size</th>
                          <th className="px-3 py-2">Cleanup</th>
                          <th className="px-3 py-2">NAS Ingest</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-rule-grey/30">
                        {folders.map((folder) => {
                          const cleanupLabel = normalizeCleanup(folder.cleanup_status);
                          const nextCleanup = nextCleanupStatus(folder.cleanup_status);
                          const ingested = isNasIngested(folder.nas_ingest_status);
                          const nextIngest = ingested ? "Pending" : "Ingested";

                          return (
                            <tr key={folder.id} className="hover:bg-sand-light/40">
                              <td className="px-3 py-2.5 align-top">
                                <div className="font-medium text-ink">{folder.folder_name}</div>
                                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                  {canEdit ? (
                                    <select
                                      aria-label={`Project for ${folder.folder_name}`}
                                      value={folder.project_slug ?? ""}
                                      onChange={(event) => {
                                        const slug = event.target.value;
                                        const match = projects.find((p) => p.slug === slug);
                                        onUpdateFolder(folder.id, {
                                          project_slug: slug || null,
                                          project_name: match ? match.name : slug || null,
                                        });
                                      }}
                                      className="h-6 max-w-[180px] rounded border border-brick/35 bg-warm-sand px-1.5 text-[11px] font-medium text-brick focus-visible:outline-2 focus-visible:outline-brick"
                                    >
                                      <option value="">Unassigned project</option>
                                      {folder.project_slug &&
                                      !projects.some((p) => p.slug === folder.project_slug) ? (
                                        <option value={folder.project_slug}>
                                          {folder.project_name || folder.project_slug}
                                        </option>
                                      ) : null}
                                      {projects.map((project) => (
                                        <option key={project.slug} value={project.slug}>
                                          {project.name}
                                        </option>
                                      ))}
                                    </select>
                                  ) : folder.project_name ? (
                                    <span className="rounded border border-brick/35 bg-warm-sand px-1.5 py-0.5 text-[10px] font-medium text-brick">
                                      {folder.project_name}
                                    </span>
                                  ) : null}
                                  {folder.parsed_year ? (
                                    <span className="rounded border border-rule-grey/45 bg-sand-light px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink/75">
                                      {folder.parsed_year}
                                    </span>
                                  ) : null}
                                  {folder.parsed_city ? (
                                    <span className="rounded border border-rule-grey/45 bg-white px-1.5 py-0.5 text-[10px] text-ink/75">
                                      {folder.parsed_city}
                                    </span>
                                  ) : null}
                                </div>
                              </td>
                              <td className="whitespace-nowrap px-3 py-2.5 align-top font-mono tabular-nums text-ink/80">
                                {formatGb(folder.effective_size_gb ?? folder.size_post_gb ?? folder.size_pre_gb)}
                              </td>
                              <td className="px-3 py-2.5 align-top">
                                {canEdit ? (
                                  <button
                                    type="button"
                                    aria-label={`Cycle cleanup status for ${folder.folder_name} to ${nextCleanup}`}
                                    title={`Click to set Cleanup to ${nextCleanup}`}
                                    onClick={() => onUpdateFolder(folder.id, { cleanup_status: nextCleanup })}
                                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors hover:border-brick focus-visible:outline-2 focus-visible:outline-brick ${
                                      cleanupLabel === "Complete"
                                        ? "border-brick/40 bg-warm-sand text-ink"
                                        : cleanupLabel === "In Progress"
                                          ? "border-rule-grey/70 bg-sand-deep/65 text-ink"
                                          : "border-rule-grey/45 bg-white text-ink/60"
                                    }`}
                                  >
                                    {cleanupLabel === "Complete" ? (
                                      <Check aria-hidden="true" className="size-3 text-brick" />
                                    ) : null}
                                    {cleanupLabel}
                                  </button>
                                ) : (
                                  <span className="text-ink/75">{folder.cleanup_status || "Not Done"}</span>
                                )}
                              </td>
                              <td className="px-3 py-2.5 align-top">
                                {canEdit ? (
                                  <button
                                    type="button"
                                    aria-label={`Toggle NAS ingest for ${folder.folder_name} to ${nextIngest}`}
                                    title={`Click to set NAS Ingest to ${nextIngest}`}
                                    onClick={() => onUpdateFolder(folder.id, { nas_ingest_status: nextIngest })}
                                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors hover:border-brick focus-visible:outline-2 focus-visible:outline-brick ${
                                      ingested
                                        ? "border-brick/40 bg-warm-sand text-ink"
                                        : "border-rule-grey/45 bg-white text-ink/60"
                                    }`}
                                  >
                                    {ingested ? <Check aria-hidden="true" className="size-3 text-brick" /> : null}
                                    {ingested ? "Ingested" : "Pending"}
                                  </button>
                                ) : (
                                  <span className="text-ink/75">{folder.nas_ingest_status || "Pending"}</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          ) : (
            <div role="status" className="py-12 text-center text-sm text-ink/60">
              Loading drive details…
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
