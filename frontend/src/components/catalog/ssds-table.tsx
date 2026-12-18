"use client";

import { AlertTriangle, Check, MapPin, Pencil, RotateCcw, Search, UserPlus } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type { CatalogSsd, CatalogSsdPatch } from "@/lib/catalog-api";

export type SsdWithEquipment = CatalogSsd & {
  equipment_location?: string | null;
  equipment_serial?: string | null;
};

const SSD_STATUS_CYCLE = ["FREE", "IN USE", "MAINTENANCE"] as const;

export function normalizeSsdStatus(value: string | null | undefined): (typeof SSD_STATUS_CYCLE)[number] {
  const upper = (value ?? "").trim().toUpperCase();
  if (upper === "IN USE" || upper === "IN-USE" || upper === "ASSIGNED") return "IN USE";
  if (upper === "MAINTENANCE" || upper === "SERVICE" || upper === "REPAIR") return "MAINTENANCE";
  return "FREE";
}

export function nextSsdStatus(value: string | null | undefined): (typeof SSD_STATUS_CYCLE)[number] {
  const current = normalizeSsdStatus(value);
  const idx = SSD_STATUS_CYCLE.indexOf(current);
  return SSD_STATUS_CYCLE[(idx + 1) % SSD_STATUS_CYCLE.length];
}

function isBackedUpOnHdd(value: string | null | undefined): boolean {
  const normalized = (value ?? "").trim().toLowerCase();
  return normalized === "yes" || normalized === "done" || normalized === "true";
}

function ssdStatusBadgeClass(status: string | null | undefined): string {
  const normalized = normalizeSsdStatus(status);
  if (normalized === "FREE") {
    return "border-rule-grey/55 bg-sand-light text-ink";
  }
  if (normalized === "MAINTENANCE") {
    return "border-brick/55 bg-warm-sand text-brick";
  }
  return "border-brick/45 bg-brick/10 text-brick";
}

export function SsdsTable({
  ssds,
  loading,
  canEdit,
  savingSsdId,
  onSave,
}: {
  ssds: SsdWithEquipment[];
  loading: boolean;
  canEdit: boolean;
  savingSsdId: number | null;
  onSave: (ssdId: number, patch: CatalogSsdPatch) => void;
}) {
  const [searchText, setSearchText] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "FREE" | "IN USE" | "MAINTENANCE">("ALL");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [assignedTo, setAssignedTo] = useState("");
  const [backupOnHdd, setBackupOnHdd] = useState("");
  const [availableStorage, setAvailableStorage] = useState("");
  const [notes, setNotes] = useState("");

  const startEdit = (ssd: SsdWithEquipment) => {
    setEditingId(ssd.id);
    setAssignedTo(ssd.assigned_to ?? "");
    setBackupOnHdd(ssd.backup_on_hdd ?? "");
    setAvailableStorage(ssd.available_storage ?? "");
    setNotes(ssd.notes ?? "");
  };

  const filteredSsds = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return ssds.filter((ssd) => {
      if (statusFilter !== "ALL" && normalizeSsdStatus(ssd.status) !== statusFilter) {
        return false;
      }
      if (q) {
        const haystack = [
          ssd.item_name,
          ssd.item_id,
          ssd.size_label,
          ssd.assigned_to,
          ssd.notes,
          ssd.equipment_location,
          ssd.equipment_serial,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [ssds, searchText, statusFilter]);

  if (loading) {
    return (
      <div role="status" className="py-12 text-center text-sm text-ink/60">
        Loading Field SSD allocations…
      </div>
    );
  }

  if (ssds.length === 0) {
    return (
      <div className="rounded-lg border border-rule-grey/40 bg-sand-light/40 px-6 py-12 text-center">
        <p className="font-serif text-lg text-ink">No field SSD records</p>
        <p className="mt-1 text-sm text-ink/60">
          Import a workbook containing an SSD Allocation sheet to manage portable field drives.
        </p>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label className="flex h-9 min-w-[220px] flex-1 items-center gap-2 rounded-md border border-rule-grey/55 bg-sand-light/80 px-3 transition-colors focus-within:border-brick focus-within:bg-white focus-within:ring-2 focus-within:ring-brick/12">
          <Search aria-hidden="true" className="size-4 shrink-0 text-brick" />
          <input
            aria-label="Search field SSDs"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            placeholder="Search SSD name, ID, assignee, physical location…"
            className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink/45"
          />
        </label>

        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter SSDs by status">
          {(["ALL", "FREE", "IN USE", "MAINTENANCE"] as const).map((option) => {
            const active = statusFilter === option;
            return (
              <button
                key={option}
                type="button"
                aria-pressed={active}
                onClick={() => setStatusFilter(option)}
                className={`h-9 rounded-md border px-2.5 font-mono text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
                  active
                    ? "border-brick bg-brick text-white"
                    : "border-rule-grey/55 bg-white text-ink/75 hover:bg-sand-light"
                }`}
              >
                {option === "ALL" ? "All" : option}
              </button>
            );
          })}
        </div>
      </div>

      {filteredSsds.length === 0 ? (
        <div className="rounded-lg border border-rule-grey/40 bg-sand-light/40 px-6 py-10 text-center">
          <p className="font-serif text-lg text-ink">No field SSDs match the current filters</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-rule-grey/45">
          <table className="w-full min-w-[840px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-rule-grey/45 bg-sand-light/65 text-xs font-semibold text-ink/65">
                <th className="px-3.5 py-2.5">SSD &amp; Location</th>
                <th className="px-3.5 py-2.5">Status</th>
                <th className="px-3.5 py-2.5">Assigned To</th>
                <th className="px-3.5 py-2.5">Available</th>
                <th className="px-3.5 py-2.5">Backup on HDD</th>
                <th className="px-3.5 py-2.5">Notes</th>
                {canEdit ? <th className="px-3.5 py-2.5 text-right">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-rule-grey/30">
              {filteredSsds.map((ssd) => {
                const status = normalizeSsdStatus(ssd.status);
                const nextStatus = nextSsdStatus(ssd.status);
                const backedUp = isBackedUpOnHdd(ssd.backup_on_hdd);
                const isSaving = savingSsdId === ssd.id;
                const isEditing = editingId === ssd.id;

                return (
                  <tr key={ssd.id} className={isEditing ? "bg-warm-sand/50" : "hover:bg-sand-light/55"}>
                    <td className="px-3.5 py-3 align-top">
                      <div className="font-medium text-ink">{ssd.item_name}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums text-ink/55">
                        <span>{ssd.item_id || "No ID"}</span>
                        {ssd.size_label ? <span>· {ssd.size_label}</span> : null}
                        {ssd.equipment_serial ? (
                          <span className="rounded border border-rule-grey/45 bg-white px-1.5 py-0.5 text-[10px] text-ink/70">
                            S/N {ssd.equipment_serial}
                          </span>
                        ) : null}
                      </div>
                      {ssd.equipment_location ? (
                        <div className="mt-1 inline-flex items-center gap-1 text-[11px] text-ink/65">
                          <MapPin aria-hidden="true" className="size-3 shrink-0 text-brick" />
                          <span>{ssd.equipment_location}</span>
                        </div>
                      ) : null}
                    </td>

                    <td className="px-3.5 py-3 align-top">
                      {canEdit ? (
                        <button
                          type="button"
                          disabled={isSaving}
                          aria-label={`Cycle status for ${ssd.item_name} to ${nextStatus}`}
                          title={`Click to set status to ${nextStatus}`}
                          onClick={() => onSave(ssd.id, { status: nextStatus })}
                          className={`inline-flex rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-semibold transition-colors hover:border-brick focus-visible:outline-2 focus-visible:outline-brick disabled:opacity-60 ${ssdStatusBadgeClass(
                            status,
                          )}`}
                        >
                          {status}
                        </button>
                      ) : (
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold ${ssdStatusBadgeClass(
                            status,
                          )}`}
                        >
                          {status}
                        </span>
                      )}
                    </td>

                    <td className="px-3.5 py-3 align-top text-xs text-ink">
                      {isEditing ? (
                        <input
                          aria-label={`Assigned to for ${ssd.item_name}`}
                          value={assignedTo}
                          onChange={(event) => setAssignedTo(event.target.value)}
                          placeholder="Assignee name"
                          className="h-8 w-36 rounded border border-rule-grey/60 bg-white px-2 text-xs text-ink focus-visible:outline-2 focus-visible:outline-brick"
                        />
                      ) : (
                        <span className={ssd.assigned_to ? "font-medium text-ink" : "text-ink/50"}>
                          {ssd.assigned_to || "Unassigned"}
                        </span>
                      )}
                    </td>

                    <td className="px-3.5 py-3 align-top font-mono text-xs tabular-nums text-ink">
                      {isEditing ? (
                        <input
                          aria-label={`Available storage for ${ssd.item_name}`}
                          value={availableStorage}
                          onChange={(event) => setAvailableStorage(event.target.value)}
                          placeholder="e.g. 1.2 TB"
                          className="h-8 w-24 rounded border border-rule-grey/60 bg-white px-2 font-mono text-xs text-ink focus-visible:outline-2 focus-visible:outline-brick"
                        />
                      ) : (
                        ssd.available_storage || "—"
                      )}
                    </td>

                    <td className="px-3.5 py-3 align-top">
                      {isEditing ? (
                        <input
                          aria-label={`Backup on HDD for ${ssd.item_name}`}
                          value={backupOnHdd}
                          onChange={(event) => setBackupOnHdd(event.target.value)}
                          placeholder="Yes / No"
                          className="h-8 w-24 rounded border border-rule-grey/60 bg-white px-2 text-xs text-ink focus-visible:outline-2 focus-visible:outline-brick"
                        />
                      ) : (
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                            backedUp
                              ? "border-rule-grey/50 bg-sand-light text-ink"
                              : "border-brick/45 bg-brick/10 text-brick"
                          }`}
                        >
                          {backedUp ? (
                            <Check aria-hidden="true" className="size-3 text-brick" />
                          ) : (
                            <AlertTriangle aria-hidden="true" className="size-3" />
                          )}
                          {ssd.backup_on_hdd || "Not backed up"}
                        </span>
                      )}
                    </td>

                    <td className="max-w-[220px] px-3.5 py-3 align-top text-xs text-ink/75">
                      {isEditing ? (
                        <input
                          aria-label={`Notes for ${ssd.item_name}`}
                          value={notes}
                          onChange={(event) => setNotes(event.target.value)}
                          placeholder="Notes"
                          className="h-8 w-full min-w-[140px] rounded border border-rule-grey/60 bg-white px-2 text-xs text-ink focus-visible:outline-2 focus-visible:outline-brick"
                        />
                      ) : (
                        <span className="line-clamp-2">{ssd.notes || "—"}</span>
                      )}
                    </td>

                    {canEdit ? (
                      <td className="whitespace-nowrap px-3.5 py-3 text-right align-top">
                        {isEditing ? (
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="small"
                              disabled={isSaving}
                              className="h-7 px-2.5 text-xs"
                              onClick={() => {
                                const trimmedAssignee = assignedTo.trim();
                                onSave(ssd.id, {
                                  assigned_to: trimmedAssignee || null,
                                  status: trimmedAssignee ? "IN USE" : "FREE",
                                  backup_on_hdd: backupOnHdd.trim() || null,
                                  available_storage: availableStorage.trim() || null,
                                  notes: notes.trim() || null,
                                });
                                setEditingId(null);
                              }}
                            >
                              Save
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="small"
                              className="h-7 px-2 text-xs"
                              onClick={() => setEditingId(null)}
                            >
                              Cancel
                            </Button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1.5">
                            {status === "IN USE" ? (
                              <button
                                type="button"
                                disabled={isSaving}
                                onClick={() =>
                                  onSave(ssd.id, { status: "FREE", assigned_to: null })
                                }
                                className="inline-flex h-7 items-center gap-1 rounded border border-rule-grey/60 bg-white px-2 text-xs font-medium text-ink transition-colors hover:border-brick hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
                              >
                                <RotateCcw aria-hidden="true" className="size-3" />
                                Return
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={isSaving}
                                onClick={() => startEdit(ssd)}
                                className="inline-flex h-7 items-center gap-1 rounded border border-brick/45 bg-warm-sand px-2 text-xs font-medium text-brick transition-colors hover:bg-sand-deep/60 focus-visible:outline-2 focus-visible:outline-brick"
                              >
                                <UserPlus aria-hidden="true" className="size-3" />
                                Assign
                              </button>
                            )}
                            <button
                              type="button"
                              aria-label={`Edit ${ssd.item_name}`}
                              onClick={() => startEdit(ssd)}
                              className="grid size-7 place-items-center rounded text-ink/60 transition-colors hover:bg-sand-light hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
                            >
                              <Pencil aria-hidden="true" className="size-3.5" />
                            </button>
                          </div>
                        )}
                      </td>
                    ) : null}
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
