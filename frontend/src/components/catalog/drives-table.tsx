"use client";

import { AlertTriangle, Check, MapPin, Search } from "lucide-react";
import { useMemo, useState } from "react";
import ClickSpark from "@/components/react-bits/ClickSpark";
import type { CatalogAnomaly, CatalogDrive, CatalogDrivePatch } from "@/lib/catalog-api";

export type DriveWithEquipment = CatalogDrive & {
  equipment_location?: string | null;
  equipment_serial?: string | null;
};

const HEALTH_CYCLE = ["Good", "OK", "Critical", "Dead"] as const;

export function normalizeHealth(value: string | null | undefined): "Good" | "OK" | "Critical" | "Dead" | "Unknown" {
  const normalized = (value ?? "").trim().toLowerCase();
  if (normalized === "good" || normalized === "healthy") return "Good";
  if (normalized === "ok" || normalized === "fair" || normalized === "moderate") return "OK";
  if (normalized === "critical" || normalized === "poor" || normalized === "failing") return "Critical";
  if (normalized === "dead" || normalized === "failed" || normalized === "corrupt") return "Dead";
  return "Unknown";
}

export function nextHealthState(current: string | null | undefined): (typeof HEALTH_CYCLE)[number] {
  const normalized = normalizeHealth(current);
  const idx = HEALTH_CYCLE.indexOf(normalized as (typeof HEALTH_CYCLE)[number]);
  if (idx === -1) return "Good";
  return HEALTH_CYCLE[(idx + 1) % HEALTH_CYCLE.length];
}

export function isOnNas(value: string | null | undefined): boolean {
  const normalized = (value ?? "").trim().toLowerCase();
  return normalized === "yes" || normalized === "done" || normalized === "true" || normalized === "migrated";
}

export function isFreeFileSyncDone(value: string | null | undefined): boolean {
  const normalized = (value ?? "").trim().toLowerCase();
  return normalized === "yes" || normalized === "done" || normalized === "true";
}

export function healthBadgeClass(health: string | null | undefined): string {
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

function formatGb(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(2)} TB`;
  return `${value.toFixed(1)} GB`;
}

function formatPct(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${Math.round(value)}%`;
}

function clampPct(value: number | null | undefined): number {
  if (value == null || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

export function DrivesTable({
  drives,
  anomalies,
  canEdit,
  selectedDriveId,
  savingDriveId,
  anomaliesOnly,
  onToggleAnomaliesOnly,
  onSelectDrive,
  onUpdateDrive,
}: {
  drives: DriveWithEquipment[];
  anomalies: CatalogAnomaly[];
  canEdit: boolean;
  selectedDriveId: number | null;
  savingDriveId: number | null;
  anomaliesOnly: boolean;
  onToggleAnomaliesOnly: () => void;
  onSelectDrive: (driveId: number) => void;
  onUpdateDrive: (driveId: number, patch: CatalogDrivePatch) => void;
}) {
  const [searchText, setSearchText] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<"All" | "Media Lab" | "Campus">("All");
  const [healthFilter, setHealthFilter] = useState<"All" | "Good" | "OK" | "Critical" | "Dead">("All");
  const [nasFilter, setNasFilter] = useState<"All" | "On NAS" | "Not on NAS">("All");

  const anomalyByDriveId = useMemo(() => {
    const map = new Map<number, CatalogAnomaly[]>();
    for (const item of anomalies) {
      const list = map.get(item.drive_id) ?? [];
      list.push(item);
      map.set(item.drive_id, list);
    }
    return map;
  }, [anomalies]);

  const anomalousDriveCount = anomalyByDriveId.size;

  const filteredDrives = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return drives.filter((drive) => {
      if (anomaliesOnly && !anomalyByDriveId.has(drive.id)) {
        return false;
      }
      if (categoryFilter !== "All") {
        const cat = (drive.category ?? "").trim().toLowerCase();
        if (categoryFilter === "Media Lab" && !cat.includes("media")) return false;
        if (categoryFilter === "Campus" && !cat.includes("campus")) return false;
      }
      if (healthFilter !== "All" && normalizeHealth(drive.health) !== healthFilter) {
        return false;
      }
      if (nasFilter === "On NAS" && !isOnNas(drive.moved_to_nas)) return false;
      if (nasFilter === "Not on NAS" && isOnNas(drive.moved_to_nas)) return false;
      if (q) {
        const haystack = [
          drive.display_name,
          drive.sheet_name,
          drive.category,
          drive.format,
          drive.drive_footage,
          drive.updated_by,
          drive.comments,
          drive.equipment_location,
          drive.equipment_serial,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [drives, searchText, categoryFilter, healthFilter, nasFilter, anomaliesOnly, anomalyByDriveId]);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label className="flex h-9 min-w-[220px] flex-1 items-center gap-2 rounded-md border border-rule-grey/55 bg-sand-light/80 px-3 transition-colors focus-within:border-brick focus-within:bg-white focus-within:ring-2 focus-within:ring-brick/12">
          <Search aria-hidden="true" className="size-4 shrink-0 text-brick" />
          <input
            aria-label="Search drives"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            placeholder="Search drive, sheet, serial, location, footage…"
            className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink/45"
          />
        </label>

        <select
          aria-label="Filter by category"
          value={categoryFilter}
          onChange={(event) => setCategoryFilter(event.target.value as "All" | "Media Lab" | "Campus")}
          className="h-9 rounded-md border border-rule-grey/55 bg-white px-2.5 text-sm text-ink transition-colors hover:border-rule-grey focus-visible:outline-2 focus-visible:outline-brick"
        >
          <option value="All">All categories</option>
          <option value="Media Lab">Media Lab</option>
          <option value="Campus">Campus</option>
        </select>

        <select
          aria-label="Filter by health"
          value={healthFilter}
          onChange={(event) =>
            setHealthFilter(event.target.value as "All" | "Good" | "OK" | "Critical" | "Dead")
          }
          className="h-9 rounded-md border border-rule-grey/55 bg-white px-2.5 text-sm text-ink transition-colors hover:border-rule-grey focus-visible:outline-2 focus-visible:outline-brick"
        >
          <option value="All">All health states</option>
          <option value="Good">Good</option>
          <option value="OK">OK</option>
          <option value="Critical">Critical</option>
          <option value="Dead">Dead</option>
        </select>

        <select
          aria-label="Filter by NAS status"
          value={nasFilter}
          onChange={(event) => setNasFilter(event.target.value as "All" | "On NAS" | "Not on NAS")}
          className="h-9 rounded-md border border-rule-grey/55 bg-white px-2.5 text-sm text-ink transition-colors hover:border-rule-grey focus-visible:outline-2 focus-visible:outline-brick"
        >
          <option value="All">All NAS states</option>
          <option value="On NAS">On NAS</option>
          <option value="Not on NAS">Not on NAS</option>
        </select>

        <button
          type="button"
          aria-pressed={anomaliesOnly}
          onClick={onToggleAnomaliesOnly}
          className={`inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
            anomaliesOnly
              ? "border-brick bg-brick text-white"
              : anomalousDriveCount > 0
                ? "border-brick/45 bg-brick/10 text-brick hover:bg-brick/15"
                : "border-rule-grey/55 bg-sand-light text-ink/70 hover:bg-warm-sand"
          }`}
        >
          <AlertTriangle aria-hidden="true" className="size-3.5" />
          <span>Anomalies only</span>
          <span
            className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${
              anomaliesOnly ? "bg-white/20 text-white" : "bg-white/80 text-ink"
            }`}
          >
            {anomalousDriveCount}
          </span>
        </button>
      </div>

      {canEdit ? (
        <p className="mb-2.5 text-[11px] text-ink/55">
          Tip: click any Health, NAS, or FreeFileSync pill to update inline. Click a row to inspect folders and notes.
        </p>
      ) : null}

      {filteredDrives.length === 0 ? (
        <div className="rounded-lg border border-rule-grey/40 bg-sand-light/40 px-6 py-12 text-center">
          <p className="font-serif text-lg text-ink">No drives match the current filters</p>
          <p className="mt-1 text-sm text-ink/60">Adjust or reset your filters to view all drives.</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-rule-grey/45">
          <table className="w-full min-w-[920px] border-collapse text-left text-sm">
            <thead className="sticky top-0 z-10 bg-sand-light">
              <tr className="border-b border-rule-grey/45 text-xs font-semibold text-ink/65">
                <th className="px-3.5 py-2.5">Drive &amp; Location</th>
                <th className="px-3.5 py-2.5">Capacity &amp; Utilisation</th>
                <th className="px-3.5 py-2.5">Health</th>
                <th className="px-3.5 py-2.5">Format</th>
                <th className="px-3.5 py-2.5">NAS / FreeFileSync</th>
                <th className="px-3.5 py-2.5">Footage Summary</th>
                <th className="px-3.5 py-2.5">Updated By</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule-grey/30">
              {filteredDrives.map((drive) => {
                const pct = clampPct(drive.utilisation_pct);
                const isSelected = selectedDriveId === drive.id;
                const isSaving = savingDriveId === drive.id;
                const nasDone = isOnNas(drive.moved_to_nas);
                const syncDone = isFreeFileSyncDone(drive.freefilesync_done);
                const driveAnomalies = anomalyByDriveId.get(drive.id) ?? [];
                const nextHealth = nextHealthState(drive.health);

                return (
                  <tr
                    key={drive.id}
                    tabIndex={0}
                    onClick={() => onSelectDrive(drive.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onSelectDrive(drive.id);
                      }
                    }}
                    className={`cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brick ${
                      isSelected ? "bg-warm-sand/75" : "hover:bg-warm-sand/35"
                    }`}
                  >
                    <td className="px-3.5 py-3 align-top">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-ink">{drive.display_name || drive.sheet_name}</span>
                        {driveAnomalies.length > 0 ? (
                          <span
                            title={driveAnomalies.map((a) => a.message).join(" • ")}
                            className="inline-flex items-center gap-0.5 rounded-full border border-brick/40 bg-brick/10 px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-brick"
                          >
                            <AlertTriangle aria-hidden="true" className="size-2.5" />
                            {driveAnomalies.length}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[11px] tabular-nums text-ink/55">{drive.sheet_name}</span>
                        <span className="rounded border border-rule-grey/40 bg-sand-light px-1.5 py-0.5 text-[10px] font-medium text-ink/70">
                          {drive.category || "Media Lab"}
                        </span>
                        {drive.equipment_serial ? (
                          <span className="rounded border border-rule-grey/45 bg-white px-1.5 py-0.5 font-mono text-[10px] text-ink/70">
                            S/N {drive.equipment_serial}
                          </span>
                        ) : null}
                      </div>
                      {drive.equipment_location ? (
                        <div className="mt-1 inline-flex items-center gap-1 text-[11px] text-ink/65">
                          <MapPin aria-hidden="true" className="size-3 shrink-0 text-brick" />
                          <span>{drive.equipment_location}</span>
                        </div>
                      ) : null}
                    </td>

                    <td className="w-52 px-3.5 py-3 align-top">
                      <div className="flex items-baseline justify-between gap-2 font-mono text-xs tabular-nums">
                        <span className="text-ink">
                          {formatGb(drive.utilised_gb)} / {formatGb(drive.capacity_gb)}
                        </span>
                        <span className={pct >= 95 ? "font-semibold text-brick" : "text-ink/65"}>
                          {formatPct(drive.utilisation_pct)}
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-sand-deep">
                        <div className="h-full bg-brick" style={{ width: `${pct}%` }} />
                      </div>
                    </td>

                    <td className="px-3.5 py-3 align-top">
                      {canEdit ? (
                        <ClickSpark
                          sparkColor="#8c2914"
                          sparkSize={6}
                          sparkRadius={11}
                          sparkCount={5}
                          duration={260}
                          className="inline-flex"
                        >
                          <button
                            type="button"
                            disabled={isSaving}
                            aria-label={`Cycle health for ${drive.display_name || drive.sheet_name} to ${nextHealth}`}
                            title={`Click to set health to ${nextHealth}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              onUpdateDrive(drive.id, { health: nextHealth });
                            }}
                            className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors hover:border-brick focus-visible:outline-2 focus-visible:outline-brick disabled:opacity-60 ${healthBadgeClass(
                              drive.health,
                            )}`}
                          >
                            {drive.health || "Unknown"}
                          </button>
                        </ClickSpark>
                      ) : (
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${healthBadgeClass(
                            drive.health,
                          )}`}
                        >
                          {drive.health || "Unknown"}
                        </span>
                      )}
                    </td>

                    <td className="px-3.5 py-3 align-top font-mono text-xs tabular-nums text-ink/75">{drive.format || "—"}</td>

                    <td className="px-3.5 py-3 align-top">
                      <div className="flex flex-wrap gap-1.5 text-[11px]">
                        {canEdit ? (
                          <ClickSpark
                            sparkColor="#8c2914"
                            sparkSize={6}
                            sparkRadius={11}
                            sparkCount={5}
                            duration={260}
                            className="inline-flex"
                          >
                            <button
                              type="button"
                              disabled={isSaving}
                              aria-label={`Toggle NAS status for ${drive.display_name || drive.sheet_name}`}
                              title={`Click to set Moved to NAS to ${nasDone ? "No" : "Yes"}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                onUpdateDrive(drive.id, { moved_to_nas: nasDone ? "No" : "Yes" });
                              }}
                              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 transition-colors hover:border-brick focus-visible:outline-2 focus-visible:outline-brick disabled:opacity-60 ${
                                nasDone
                                  ? "border-brick/40 bg-warm-sand text-ink"
                                  : "border-rule-grey/50 bg-white text-ink/60"
                              }`}
                            >
                              {nasDone ? <Check aria-hidden="true" className="size-3 text-brick" /> : null}
                              NAS: {nasDone ? "Yes" : drive.moved_to_nas || "No"}
                            </button>
                          </ClickSpark>
                        ) : (
                          <span
                            className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 ${
                              nasDone
                                ? "border-brick/35 bg-warm-sand text-ink"
                                : "border-rule-grey/45 bg-white text-ink/55"
                            }`}
                          >
                            {nasDone ? <Check aria-hidden="true" className="size-3 text-brick" /> : null}
                            NAS: {drive.moved_to_nas || "No"}
                          </span>
                        )}

                        {canEdit ? (
                          <ClickSpark
                            sparkColor="#8c2914"
                            sparkSize={6}
                            sparkRadius={11}
                            sparkCount={5}
                            duration={260}
                            className="inline-flex"
                          >
                            <button
                              type="button"
                              disabled={isSaving}
                              aria-label={`Toggle FreeFileSync for ${drive.display_name || drive.sheet_name}`}
                              title={`Click to set FreeFileSync to ${syncDone ? "No" : "Yes"}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                onUpdateDrive(drive.id, { freefilesync_done: syncDone ? "No" : "Yes" });
                              }}
                              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 transition-colors hover:border-brick focus-visible:outline-2 focus-visible:outline-brick disabled:opacity-60 ${
                                syncDone
                                  ? "border-rule-grey/60 bg-sand-light text-ink"
                                  : "border-rule-grey/45 bg-white text-ink/60"
                              }`}
                            >
                              {syncDone ? <Check aria-hidden="true" className="size-3 text-brick" /> : null}
                              FFS: {syncDone ? "Yes" : drive.freefilesync_done || "No"}
                            </button>
                          </ClickSpark>
                        ) : (
                          <span
                            className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 ${
                              syncDone
                                ? "border-rule-grey/55 bg-sand-light text-ink"
                                : "border-rule-grey/40 bg-white text-ink/55"
                            }`}
                          >
                            FFS: {drive.freefilesync_done || "No"}
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="max-w-[260px] px-3.5 py-3 align-top text-xs leading-5 text-ink/75">
                      <span className="line-clamp-2">{drive.drive_footage || "—"}</span>
                    </td>

                    <td className="px-3.5 py-3 align-top text-xs text-ink/70">
                      <div>{drive.updated_by || "—"}</div>
                      {drive.updated_date ? (
                        <div className="mt-0.5 font-mono text-[11px] tabular-nums text-ink/50">
                          {drive.updated_date}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
