"use client";

import {
  AlertTriangle,
  CheckCircle2,
  Download,
  HardDrive,
  MapPin,
  Package,
  Pencil,
  RefreshCw,
  Search,
  Upload,
  X,
} from "lucide-react";
import { useRef, useState, type ChangeEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import ClickSpark from "@/components/react-bits/ClickSpark";
import { Button } from "@/components/ui/button";
import {
  equipmentApi,
  type EquipmentItem,
  type EquipmentListParams,
  type EquipmentPatch,
} from "@/lib/equipment-api";

const STATUS_CYCLE = ["Good", "Working", "Needs Servicing", "Missing", "Broken / Dead"] as const;

export function nextEquipmentStatus(current: string | null | undefined): (typeof STATUS_CYCLE)[number] {
  const normalized = (current ?? "").trim().toLowerCase();
  const idx = STATUS_CYCLE.findIndex((s) => s.toLowerCase() === normalized);
  if (idx === -1) return "Good";
  return STATUS_CYCLE[(idx + 1) % STATUS_CYCLE.length];
}

function equipmentStatusBadgeClass(status: string, isDead: boolean): string {
  if (isDead || status === "Broken / Dead" || status === "Missing") {
    return "border-brick/45 bg-brick/10 text-brick";
  }
  if (status === "Needs Servicing") {
    return "border-brick/45 bg-warm-sand text-brick";
  }
  if (status === "Good" || status === "Working") {
    return "border-rule-grey/55 bg-sand-light text-ink";
  }
  return "border-rule-grey/45 bg-white text-ink/65";
}

export function EquipmentPanel({
  canEdit,
  onInspectDrive,
}: {
  canEdit: boolean;
  onInspectDrive?: (driveId: number) => void;
}) {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [searchText, setSearchText] = useState("");
  const [locationFilter, setLocationFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("All");
  const [includeDead, setIncludeDead] = useState(false);
  const [banner, setBanner] = useState<{ kind: "success" | "error"; message: string } | null>(null);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editAssignedTo, setEditAssignedTo] = useState("");
  const [editLocation, setEditLocation] = useState("");
  const [editIssue, setEditIssue] = useState("");
  const [editComments, setEditComments] = useState("");

  const queryParams: EquipmentListParams = {
    q: searchText.trim() || undefined,
    location: locationFilter || undefined,
    category: categoryFilter || undefined,
    status:
      statusFilter !== "All" && statusFilter !== "Stale > 6mo" ? statusFilter : undefined,
    stale_only: statusFilter === "Stale > 6mo" ? true : undefined,
    include_dead: includeDead,
  };

  const equipmentQuery = useQuery({
    queryKey: ["catalog-equipment", queryParams],
    queryFn: () => equipmentApi.list(queryParams),
    retry: false,
  });

  const importMutation = useMutation({
    mutationFn: (file: File) => equipmentApi.importWorkbook(file),
    onSuccess: (res) => {
      const rec = res.import;
      setBanner({
        kind: "success",
        message: `Imported "${rec.filename}" — ${rec.item_count} equipment items across ${rec.parsed_sheets.length} sheets (${rec.linked_drives} drives & ${rec.linked_ssds} SSDs linked).`,
      });
      void queryClient.invalidateQueries({ queryKey: ["catalog-equipment"] });
      void queryClient.invalidateQueries({ queryKey: ["catalog-overview"] });
      void queryClient.invalidateQueries({ queryKey: ["catalog-ssds"] });
    },
    onError: (err) => {
      setBanner({
        kind: "error",
        message: err instanceof Error ? err.message : "Could not import Equipment Excel workbook.",
      });
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, patch }: { id: number; patch: EquipmentPatch }) =>
      equipmentApi.update(id, patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["catalog-equipment"] });
    },
    onError: (err) => {
      setBanner({
        kind: "error",
        message: err instanceof Error ? err.message : "Could not update equipment item.",
      });
    },
  });

  const verifyMutation = useMutation({
    mutationFn: (id: number) => equipmentApi.verifyToday(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["catalog-equipment"] });
    },
    onError: (err) => {
      setBanner({
        kind: "error",
        message: err instanceof Error ? err.message : "Could not verify equipment item.",
      });
    },
  });

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBanner(null);
    importMutation.mutate(file);
  };

  const startQuickEdit = (item: EquipmentItem) => {
    setEditingId(item.id);
    setEditAssignedTo(item.assigned_to ?? "");
    setEditLocation(item.physical_location ?? "");
    setEditIssue(item.issue ?? "");
    setEditComments(item.comments ?? "");
  };

  const data = equipmentQuery.data;
  const summary = data?.summary;
  const items = data?.items ?? [];
  const locations = data?.locations ?? [];
  const categories = data?.categories ?? [];
  const totalActive = summary ? Math.max(0, summary.total - summary.dead) : 0;

  return (
    <div className="space-y-4">
      {banner ? (
        <div
          role={banner.kind === "error" ? "alert" : "status"}
          className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-sm ${
            banner.kind === "error"
              ? "border-brick/40 bg-sand-light text-brick"
              : "border-rule-grey/50 bg-warm-sand/75 text-ink"
          }`}
        >
          <span>{banner.message}</span>
          <button
            type="button"
            aria-label="Dismiss equipment notification"
            onClick={() => setBanner(null)}
            className="grid size-7 place-items-center rounded text-ink/60 transition-colors hover:bg-sand-deep/50 hover:text-ink"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>
      ) : null}

      {/* Summary KPI Bar */}
      {summary ? (
        <section
          aria-label="Equipment inventory summary"
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6"
        >
          <div className="iihs-kpi-card rounded-lg border border-rule-grey/45 bg-sand-light/45 p-3">
            <p className="text-[11px] font-medium text-ink/60">Total Active</p>
            <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">{totalActive}</p>
            <p className="mt-0.5 font-mono text-[10px] tabular-nums text-ink/55">
              {summary.dead} dead / discarded
            </p>
          </div>
          <div className="iihs-kpi-card rounded-lg border border-rule-grey/45 bg-sand-light/45 p-3">
            <p className="text-[11px] font-medium text-ink/60">Good / Working</p>
            <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">{summary.good}</p>
            <p className="mt-0.5 font-mono text-[10px] tabular-nums text-ink/55">Ready for field use</p>
          </div>
          <div className="iihs-kpi-card rounded-lg border border-rule-grey/45 bg-sand-light/45 p-3">
            <p className="text-[11px] font-medium text-ink/60">Needs Servicing</p>
            <p
              className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                summary.needs_servicing > 0 ? "text-brick" : "text-ink"
              }`}
            >
              {summary.needs_servicing}
            </p>
            <p className="mt-0.5 font-mono text-[10px] tabular-nums text-ink/55">Maintenance queue</p>
          </div>
          <div className="iihs-kpi-card rounded-lg border border-rule-grey/45 bg-sand-light/45 p-3">
            <p className="text-[11px] font-medium text-ink/60">Missing</p>
            <p
              className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                summary.missing > 0 ? "text-brick" : "text-ink"
              }`}
            >
              {summary.missing}
            </p>
            <p className="mt-0.5 font-mono text-[10px] tabular-nums text-ink/55">Unaccounted assets</p>
          </div>
          <div className="iihs-kpi-card rounded-lg border border-rule-grey/45 bg-sand-light/45 p-3">
            <p className="text-[11px] font-medium text-ink/60">Stale Verification &gt; 6mo</p>
            <p
              className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                summary.stale_verification > 0 ? "text-brick" : "text-ink"
              }`}
            >
              {summary.stale_verification}
            </p>
            <p className="mt-0.5 font-mono text-[10px] tabular-nums text-ink/55">Due for physical check</p>
          </div>
          <div className="iihs-kpi-card rounded-lg border border-rule-grey/45 bg-sand-light/45 p-3">
            <p className="text-[11px] font-medium text-ink/60">Linked Drives / SSDs</p>
            <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">
              {summary.linked_storage}
            </p>
            <p className="mt-0.5 font-mono text-[10px] tabular-nums text-ink/55">Cross-referenced media</p>
          </div>
        </section>
      ) : null}

      {/* Controls & Filters Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <label className="flex h-9 min-w-[200px] flex-1 items-center gap-2 rounded-md border border-rule-grey/55 bg-sand-light/80 px-3 transition-colors focus-within:border-brick focus-within:bg-white focus-within:ring-2 focus-within:ring-brick/12">
            <Search aria-hidden="true" className="size-4 shrink-0 text-brick" />
            <input
              aria-label="Search equipment"
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              placeholder="Search item, serial #, location, assignee, PO…"
              className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink/45"
            />
          </label>

          <select
            aria-label="Filter equipment by location"
            value={locationFilter}
            onChange={(event) => setLocationFilter(event.target.value)}
            className="h-9 rounded-md border border-rule-grey/55 bg-white px-2.5 text-sm text-ink transition-colors hover:border-rule-grey focus-visible:outline-2 focus-visible:outline-brick"
          >
            <option value="">All locations</option>
            {locations.map((loc) => (
              <option key={loc} value={loc}>
                {loc}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter equipment by category"
            value={categoryFilter}
            onChange={(event) => setCategoryFilter(event.target.value)}
            className="h-9 rounded-md border border-rule-grey/55 bg-white px-2.5 text-sm text-ink transition-colors hover:border-rule-grey focus-visible:outline-2 focus-visible:outline-brick"
          >
            <option value="">All categories</option>
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter equipment by status"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
            className="h-9 rounded-md border border-rule-grey/55 bg-white px-2.5 text-sm text-ink transition-colors hover:border-rule-grey focus-visible:outline-2 focus-visible:outline-brick"
          >
            <option value="All">All statuses</option>
            <option value="Good">Good</option>
            <option value="Working">Working</option>
            <option value="Needs Servicing">Needs Servicing</option>
            <option value="Missing">Missing</option>
            <option value="Stale > 6mo">Stale &gt; 6mo</option>
          </select>

          <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border border-rule-grey/55 bg-white px-2.5 text-xs font-medium text-ink/80 hover:bg-sand-light">
            <input
              type="checkbox"
              checked={includeDead}
              onChange={(event) => setIncludeDead(event.target.checked)}
              className="accent-brick"
            />
            <span>Include Dead/Discarded</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canEdit ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx"
                aria-label="Import Equipment Excel workbook"
                onChange={handleFileChange}
                className="hidden"
              />
              <Button
                type="button"
                size="small"
                disabled={importMutation.isPending}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload aria-hidden="true" className="size-3.5" />
                {importMutation.isPending ? "Importing…" : "Import Equipment Excel (.xlsx)"}
              </Button>
            </>
          ) : null}

          <a
            href={equipmentApi.exportCsvUrl(queryParams)}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-[5px] border border-rule-grey/80 bg-white px-3 text-xs font-medium text-ink transition-colors hover:border-ink/40 hover:bg-sand-light focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
          >
            <Download aria-hidden="true" className="size-3.5" />
            Export CSV
          </a>
        </div>
      </div>

      {/* Equipment Table */}
      {equipmentQuery.isLoading ? (
        <div role="status" className="py-12 text-center text-sm text-ink/60">
          Loading Equipment Inventory…
        </div>
      ) : equipmentQuery.isError ? (
        <div role="alert" className="rounded-lg border border-brick/40 bg-sand-light/60 px-6 py-10 text-center">
          <p className="font-serif text-lg text-ink">Could not load equipment inventory</p>
          <p className="mt-1 text-sm text-ink/65">
            {equipmentQuery.error instanceof Error ? equipmentQuery.error.message : "Request failed"}
          </p>
          <Button
            type="button"
            variant="outline"
            size="small"
            className="mt-4"
            onClick={() => void equipmentQuery.refetch()}
          >
            <RefreshCw aria-hidden="true" className="size-3.5" />
            Try again
          </Button>
        </div>
      ) : summary && summary.total === 0 ? (
        <div className="rounded-lg border border-rule-grey/40 bg-sand-light/40 px-6 py-12 text-center">
          <Package aria-hidden="true" className="mx-auto size-8 text-brick/75" strokeWidth={1.5} />
          <p className="mt-3 font-serif text-lg text-ink">No equipment inventory imported yet</p>
          <p className="mt-1 text-sm text-ink/60">
            Import the 14-sheet IIHS Media Lab Equipment Excel workbook to track cameras, lenses, audio gear,
            and cross-linked hard drives.
          </p>
          {canEdit ? (
            <Button
              type="button"
              size="small"
              className="mt-4"
              disabled={importMutation.isPending}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload aria-hidden="true" className="size-3.5" />
              Import Equipment Excel (.xlsx)
            </Button>
          ) : null}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-lg border border-rule-grey/40 bg-sand-light/40 px-6 py-10 text-center">
          <p className="font-serif text-lg text-ink">No equipment items match the current filters</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-rule-grey/45">
          <table className="w-full min-w-[960px] border-collapse text-left text-sm">
            <thead className="sticky top-0 z-10 bg-sand-light">
              <tr className="border-b border-rule-grey/45 text-xs font-semibold text-ink/65">
                <th className="px-3.5 py-2.5">Equipment Item</th>
                <th className="px-3.5 py-2.5">Location &amp; Storage</th>
                <th className="px-3.5 py-2.5">Status</th>
                <th className="px-3.5 py-2.5">Assigned / Issue</th>
                <th className="px-3.5 py-2.5">Last Verified</th>
                {canEdit ? <th className="px-3.5 py-2.5 text-right">Actions</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-rule-grey/30">
              {items.map((item) => {
                const nextStatus = nextEquipmentStatus(item.status);
                const isEditing = editingId === item.id;
                const isUpdating = updateMutation.isPending && updateMutation.variables?.id === item.id;
                const isVerifying = verifyMutation.isPending && verifyMutation.variables === item.id;

                return (
                  <tr
                    key={item.id}
                    className={
                      isEditing
                        ? "bg-warm-sand/55"
                        : item.is_dead_asset
                          ? "bg-sand-light/35 text-ink/65 hover:bg-warm-sand/35"
                          : "hover:bg-warm-sand/35"
                    }
                  >
                    <td className="px-3.5 py-3 align-top">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-ink">{item.item_name}</span>
                        {item.quantity != null && item.quantity > 1 ? (
                          <span className="rounded border border-rule-grey/45 bg-sand-light px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink/75">
                            ×{item.quantity}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink/60">
                        <span className="rounded border border-rule-grey/40 bg-sand-light px-1.5 py-0.5 text-[10px] font-medium text-ink/75">
                          {item.category || "Equipment"}
                        </span>
                        {item.serial_number ? (
                          <span className="font-mono text-[10px] tabular-nums">S/N {item.serial_number}</span>
                        ) : null}
                        {item.linked_drive_id != null ? (
                          <button
                            type="button"
                            onClick={() => onInspectDrive?.(item.linked_drive_id!)}
                            className="inline-flex items-center gap-1 rounded border border-brick/35 bg-warm-sand px-1.5 py-0.5 text-[10px] font-medium text-brick hover:border-brick focus-visible:outline-2 focus-visible:outline-brick"
                          >
                            <HardDrive aria-hidden="true" className="size-2.5" />
                            Linked Drive #{item.linked_drive_id}
                          </button>
                        ) : null}
                        {item.linked_ssd_id != null ? (
                          <span className="inline-flex items-center gap-1 rounded border border-rule-grey/50 bg-warm-sand/70 px-1.5 py-0.5 text-[10px] font-medium text-ink/80">
                            Linked SSD #{item.linked_ssd_id}
                          </span>
                        ) : null}
                      </div>
                    </td>

                    <td className="px-3.5 py-3 align-top text-xs">
                      <div className="font-medium text-ink">{item.location_group || item.sheet_name}</div>
                      {isEditing ? (
                        <input
                          aria-label={`Physical location for ${item.item_name}`}
                          value={editLocation}
                          onChange={(event) => setEditLocation(event.target.value)}
                          placeholder="Cupboard / shelf"
                          className="mt-1 h-7 w-40 rounded border border-rule-grey/60 bg-white px-2 text-xs text-ink focus-visible:outline-2 focus-visible:outline-brick"
                        />
                      ) : item.physical_location ? (
                        <div className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-ink/65">
                          <MapPin aria-hidden="true" className="size-3 shrink-0 text-brick" />
                          <span>{item.physical_location}</span>
                        </div>
                      ) : (
                        <span className="text-[11px] text-ink/45">—</span>
                      )}
                    </td>

                    <td className="px-3.5 py-3 align-top">
                      {canEdit ? (
                        <button
                          type="button"
                          disabled={isUpdating}
                          aria-label={`Cycle status for ${item.item_name} to ${nextStatus}`}
                          title={`Click to set status to ${nextStatus}`}
                          onClick={() => updateMutation.mutate({ id: item.id, patch: { status: nextStatus } })}
                          className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors hover:border-brick focus-visible:outline-2 focus-visible:outline-brick disabled:opacity-60 ${equipmentStatusBadgeClass(
                            item.status,
                            item.is_dead_asset,
                          )}`}
                        >
                          {item.status || "Unknown"}
                        </button>
                      ) : (
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${equipmentStatusBadgeClass(
                            item.status,
                            item.is_dead_asset,
                          )}`}
                        >
                          {item.status || "Unknown"}
                        </span>
                      )}
                    </td>

                    <td className="max-w-[230px] px-3.5 py-3 align-top text-xs">
                      {isEditing ? (
                        <div className="space-y-1.5">
                          <input
                            aria-label={`Assigned to for ${item.item_name}`}
                            value={editAssignedTo}
                            onChange={(event) => setEditAssignedTo(event.target.value)}
                            placeholder="Assigned to"
                            className="h-7 w-full rounded border border-rule-grey/60 bg-white px-2 text-xs text-ink focus-visible:outline-2 focus-visible:outline-brick"
                          />
                          <input
                            aria-label={`Issue for ${item.item_name}`}
                            value={editIssue}
                            onChange={(event) => setEditIssue(event.target.value)}
                            placeholder="Issue / service note"
                            className="h-7 w-full rounded border border-rule-grey/60 bg-white px-2 text-xs text-ink focus-visible:outline-2 focus-visible:outline-brick"
                          />
                          <input
                            aria-label={`Comments for ${item.item_name}`}
                            value={editComments}
                            onChange={(event) => setEditComments(event.target.value)}
                            placeholder="Comments"
                            className="h-7 w-full rounded border border-rule-grey/60 bg-white px-2 text-xs text-ink focus-visible:outline-2 focus-visible:outline-brick"
                          />
                        </div>
                      ) : (
                        <>
                          <div className={item.assigned_to ? "font-medium text-ink" : "text-ink/45"}>
                            {item.assigned_to || "Unassigned"}
                          </div>
                          {item.issue ? (
                            <p className="mt-0.5 line-clamp-2 text-[11px] text-brick">{item.issue}</p>
                          ) : item.comments ? (
                            <p className="mt-0.5 line-clamp-1 text-[11px] text-ink/60">{item.comments}</p>
                          ) : null}
                        </>
                      )}
                    </td>

                    <td className="whitespace-nowrap px-3.5 py-3 align-top text-xs">
                      <div className="flex items-center gap-1.5 font-mono tabular-nums text-ink">
                        <span>{item.last_verified_date || "Never"}</span>
                        {item.is_stale_verification ? (
                          <span
                            title="Verification older than 6 months"
                            className="inline-flex items-center gap-0.5 rounded-full border border-brick/40 bg-brick/10 px-1.5 py-0.5 text-[10px] font-medium text-brick"
                          >
                            <AlertTriangle aria-hidden="true" className="size-2.5" />
                            Stale
                          </span>
                        ) : null}
                      </div>
                      {item.verified_by ? (
                        <div className="mt-0.5 text-[11px] text-ink/55">{item.verified_by}</div>
                      ) : null}
                    </td>

                    {canEdit ? (
                      <td className="whitespace-nowrap px-3.5 py-3 text-right align-top">
                        {isEditing ? (
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="small"
                              disabled={isUpdating}
                              className="h-7 px-2.5 text-xs"
                              onClick={() => {
                                updateMutation.mutate({
                                  id: item.id,
                                  patch: {
                                    assigned_to: editAssignedTo.trim(),
                                    physical_location: editLocation.trim(),
                                    issue: editIssue.trim(),
                                    comments: editComments.trim(),
                                  },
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
                            <ClickSpark
                              sparkColor="#8c2914"
                              sparkSize={7}
                              sparkRadius={12}
                              sparkCount={5}
                              duration={280}
                              className="inline-flex"
                            >
                              <button
                                type="button"
                                disabled={isVerifying}
                                aria-label={`Verify ${item.item_name} today`}
                                onClick={() => verifyMutation.mutate(item.id)}
                                className="inline-flex h-7 items-center gap-1 rounded border border-rule-grey/60 bg-white px-2 text-xs font-medium text-ink transition-colors hover:border-brick hover:text-brick focus-visible:outline-2 focus-visible:outline-brick disabled:opacity-60"
                              >
                                <CheckCircle2 aria-hidden="true" className="size-3 text-brick" />
                                {isVerifying ? "…" : "Verify Today"}
                              </button>
                            </ClickSpark>
                            <button
                              type="button"
                              aria-label={`Edit ${item.item_name}`}
                              onClick={() => startQuickEdit(item)}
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
