"use client";

import dynamic from "next/dynamic";
import Image from "next/image";
import Link from "next/link";
import { AlertTriangle, Download, HardDrive, RefreshCw, Settings, Upload, Users, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArchiveSectionNav } from "@/components/archive/archive-section-nav";
import { SessionActions } from "@/components/auth/session-actions";
import ClickSpark from "@/components/react-bits/ClickSpark";
import SplitText from "@/components/react-bits/SplitText";
import { Button } from "@/components/ui/button";
import {
  CatalogApiError,
  catalogApi,
  type CatalogDrivePatch,
  type CatalogFolderPatch,
  type CatalogSsdPatch,
} from "@/lib/catalog-api";
import { facesApi } from "@/lib/faces-api";
import type { AuthenticatedUser } from "@/lib/server-session";
import type { ExtendedFolderPatch } from "./drive-detail-drawer";

const ArchiveHairline = dynamic(
  () => import("@/components/ui/archive-hairline").then((mod) => mod.ArchiveHairline),
);
const DrivesTable = dynamic(() => import("./drives-table").then((mod) => mod.DrivesTable));
const DriveDetailDrawer = dynamic(() => import("./drive-detail-drawer").then((mod) => mod.DriveDetailDrawer));
const SsdsTable = dynamic(() => import("./ssds-table").then((mod) => mod.SsdsTable));
const EquipmentPanel = dynamic(() => import("./equipment-panel").then((mod) => mod.EquipmentPanel));
const DuplicatesPanel = dynamic(() => import("./duplicates-panel").then((mod) => mod.DuplicatesPanel));

type SubTab = "drives" | "ssds" | "equipment" | "duplicates";

export function canEditCatalog(role: AuthenticatedUser["role"]): boolean {
  return ["SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR"].includes(role);
}

function formatTb(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value.toFixed(2)} TB`;
}

function formatPct(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${Math.round(value)}%`;
}

function clampPct(value: number | null | undefined): number {
  if (value == null || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

export function DrivesShell({ user }: { user: AuthenticatedUser }) {
  const queryClient = useQueryClient();
  const canEdit = canEditCatalog(user.role);
  const canManageUsers = user.role === "SUPER_ADMIN" || user.role === "ADMIN";
  const canSearchPeople = ["SUPER_ADMIN", "ADMIN", "REVIEWER"].includes(user.role);

  const [subTab, setSubTab] = useState<SubTab>("drives");
  const [anomaliesOnly, setAnomaliesOnly] = useState(false);
  const [selectedDriveId, setSelectedDriveId] = useState<number | null>(null);
  const [importBanner, setImportBanner] = useState<{ kind: "success" | "error"; message: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const faceStatus = useQuery({
    queryKey: ["face-search-status"],
    queryFn: facesApi.status,
    enabled: canSearchPeople,
    retry: false,
  });
  const facesEnabled = canSearchPeople && faceStatus.data?.enabled === true;

  const overviewQuery = useQuery({
    queryKey: ["catalog-overview"],
    queryFn: catalogApi.overview,
    retry: false,
  });

  const ssdsQuery = useQuery({
    queryKey: ["catalog-ssds"],
    queryFn: catalogApi.ssds,
    enabled: overviewQuery.data?.enabled !== false,
    retry: false,
  });

  const duplicatesQuery = useQuery({
    queryKey: ["catalog-duplicates"],
    queryFn: () => catalogApi.duplicates(),
    enabled: overviewQuery.data?.enabled !== false,
    retry: false,
  });

  const driveDetailQuery = useQuery({
    queryKey: ["catalog-drive-detail", selectedDriveId],
    queryFn: () => catalogApi.driveDetail(selectedDriveId!),
    enabled: selectedDriveId !== null,
    retry: false,
  });

  const importMutation = useMutation({
    mutationFn: (file: File) => catalogApi.importWorkbook(file),
    onSuccess: (result) => {
      const rec = result.import;
      setImportBanner({
        kind: "success",
        message: `Imported "${rec.filename}" — ${rec.drive_count} drives, ${rec.folder_count} folders, ${rec.ssd_count} field SSDs (${result.anomalies_count} checks flagged).`,
      });
      void queryClient.invalidateQueries({ queryKey: ["catalog-overview"] });
      void queryClient.invalidateQueries({ queryKey: ["catalog-ssds"] });
      void queryClient.invalidateQueries({ queryKey: ["catalog-duplicates"] });
      if (selectedDriveId !== null) {
        void queryClient.invalidateQueries({ queryKey: ["catalog-drive-detail", selectedDriveId] });
      }
    },
    onError: (error) => {
      setImportBanner({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not import Excel workbook.",
      });
    },
  });

  const updateDriveMutation = useMutation({
    mutationFn: ({ driveId, patch }: { driveId: number; patch: CatalogDrivePatch }) =>
      catalogApi.updateDrive(driveId, patch),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({ queryKey: ["catalog-overview"] });
      void queryClient.invalidateQueries({ queryKey: ["catalog-duplicates"] });
      void queryClient.invalidateQueries({ queryKey: ["catalog-drive-detail", variables.driveId] });
    },
  });

  const updateFolderMutation = useMutation({
    mutationFn: ({ folderId, patch }: { folderId: number; patch: ExtendedFolderPatch }) =>
      catalogApi.updateFolder(folderId, patch as CatalogFolderPatch),
    onSuccess: () => {
      if (selectedDriveId !== null) {
        void queryClient.invalidateQueries({ queryKey: ["catalog-drive-detail", selectedDriveId] });
      }
      void queryClient.invalidateQueries({ queryKey: ["catalog-overview"] });
      void queryClient.invalidateQueries({ queryKey: ["catalog-duplicates"] });
    },
  });

  const updateSsdMutation = useMutation({
    mutationFn: ({ ssdId, patch }: { ssdId: number; patch: CatalogSsdPatch }) =>
      catalogApi.updateSsd(ssdId, patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["catalog-ssds"] });
      void queryClient.invalidateQueries({ queryKey: ["catalog-overview"] });
    },
  });

  useEffect(() => {
    if (selectedDriveId === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedDriveId(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedDriveId]);

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setImportBanner(null);
    importMutation.mutate(file);
  };

  const overview = overviewQuery.data;
  const summary = overview?.summary;
  const drives = useMemo(() => overview?.drives ?? [], [overview?.drives]);
  const anomalies = useMemo(() => overview?.anomalies ?? [], [overview?.anomalies]);
  const projects = useMemo(() => overview?.projects ?? [], [overview?.projects]);
  const ssds = useMemo(() => ssdsQuery.data?.ssds ?? [], [ssdsQuery.data?.ssds]);
  const duplicateSummary = duplicatesQuery.data?.summary;

  const catalogDisabled =
    overview?.enabled === false ||
    (overviewQuery.error instanceof CatalogApiError && overviewQuery.error.status === 404);

  const isEmptyDrives =
    !overviewQuery.isLoading && !overviewQuery.isError && !catalogDisabled && (summary?.drive_count ?? 0) === 0;

  return (
    <main className="min-h-dvh bg-warm-sand p-2 sm:p-3">
      <section
        aria-label="IIHS Inventory Registry"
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
              <SplitText
                text="Inventory Registry"
                tag="h1"
                effect="rise"
                trigger="load"
                duration={0.5}
                delay={25}
                textAlign="left"
                className="font-serif text-xl text-ink"
              />
              {overview?.last_import ? (
                <p className="truncate font-mono text-[11px] tabular-nums text-ink/55">
                  Last drive import: {overview.last_import.filename} ·{" "}
                  {new Date(overview.last_import.imported_at).toLocaleDateString()}
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canEdit ? (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx"
                  aria-label="Import Excel workbook"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <ClickSpark
                  sparkColor="#8c2914"
                  sparkSize={8}
                  sparkRadius={14}
                  sparkCount={6}
                  duration={300}
                  className="inline-flex"
                >
                  <Button
                    type="button"
                    size="small"
                    disabled={importMutation.isPending || catalogDisabled}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload aria-hidden="true" className="size-4" />
                    {importMutation.isPending ? "Importing…" : "Import Excel (.xlsx)"}
                  </Button>
                </ClickSpark>
              </>
            ) : null}

            <a
              href={catalogApi.exportCsvUrl()}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-[5px] border border-rule-grey/80 bg-white px-3 text-sm font-medium text-ink transition-colors duration-150 hover:border-ink/40 hover:bg-sand-light focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
            >
              <Download aria-hidden="true" className="size-4" />
              Export CSV
            </a>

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

        <ArchiveSectionNav active="drives" canPeople={facesEnabled} canReview={facesEnabled} />

        {importBanner ? (
          <div
            role={importBanner.kind === "error" ? "alert" : "status"}
            className={`flex items-center justify-between gap-3 border-b px-4 py-2.5 text-sm sm:px-6 ${
              importBanner.kind === "error"
                ? "border-brick/35 bg-sand-light text-brick"
                : "border-rule-grey/45 bg-warm-sand/75 text-ink"
            }`}
          >
            <span>{importBanner.message}</span>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => setImportBanner(null)}
              className="grid size-7 place-items-center rounded text-ink/60 transition-colors hover:bg-sand-deep/50 hover:text-ink"
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1 flex-col">
          {overviewQuery.isLoading ? (
            <div role="status" className="grid flex-1 place-items-center py-20 text-sm text-ink/60">
              Loading IIHS Inventory Registry…
            </div>
          ) : catalogDisabled ? (
            <div className="grid flex-1 place-items-center px-6 py-16 text-center">
              <div className="max-w-md">
                <HardDrive aria-hidden="true" className="mx-auto size-9 text-brick/75" strokeWidth={1.5} />
                <h2 className="mt-4 font-serif text-xl font-normal text-ink">Archive catalog is disabled</h2>
                <p className="mt-2 text-sm leading-6 text-ink/65">
                  The Inventory Registry is turned off in this environment. Ask an administrator to enable{" "}
                  <code className="font-mono text-xs text-ink">IIHS_CATALOG_ENABLED</code>.
                </p>
              </div>
            </div>
          ) : overviewQuery.isError ? (
            <div role="alert" className="grid flex-1 place-items-center px-6 py-16 text-center">
              <div className="max-w-md">
                <h2 className="font-serif text-xl font-normal text-ink">Registry unavailable</h2>
                <p className="mt-2 text-sm text-ink/65">
                  {overviewQuery.error instanceof Error
                    ? overviewQuery.error.message
                    : "Could not load the IIHS Inventory Registry."}
                </p>
                <Button type="button" variant="outline" className="mt-4" onClick={() => void overviewQuery.refetch()}>
                  <RefreshCw aria-hidden="true" className="size-4" />
                  Try again
                </Button>
              </div>
            </div>
          ) : summary ? (
            <>
              {/* Storage KPI Strip */}
              {!isEmptyDrives ? (
                <section
                  aria-label="Storage summary"
                  className="border-b border-rule-grey/45 bg-sand-light/55 px-4 py-4 sm:px-6"
                >
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                    <div className="iihs-kpi-card rounded-lg border border-rule-grey/45 bg-white p-3.5">
                      <p className="text-xs font-medium text-ink/60">Total Capacity</p>
                      <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">
                        {formatTb(summary.total_capacity_tb)}
                      </p>
                      <p className="mt-1 font-mono text-[11px] tabular-nums text-ink/55">
                        {summary.drive_count} drives · {summary.folder_count} folders
                      </p>
                    </div>

                    <div className="iihs-kpi-card rounded-lg border border-rule-grey/45 bg-white p-3.5">
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="text-xs font-medium text-ink/60">Utilized</p>
                        <span className="font-mono text-xs font-semibold tabular-nums text-brick">
                          {formatPct(summary.utilisation_pct)}
                        </span>
                      </div>
                      <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">
                        {formatTb(summary.total_utilised_tb)}
                      </p>
                      <div aria-hidden="true" className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-sand-deep">
                        <div className="h-full bg-brick" style={{ width: `${clampPct(summary.utilisation_pct)}%` }} />
                      </div>
                    </div>

                    <div className="iihs-kpi-card rounded-lg border border-rule-grey/45 bg-white p-3.5">
                      <p className="text-xs font-medium text-ink/60">Available Space</p>
                      <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">
                        {formatTb(summary.total_available_tb)}
                      </p>
                      <p className="mt-1 font-mono text-[11px] tabular-nums text-ink/55">
                        {summary.nas_migrated_count} / {summary.drive_count} on NAS
                      </p>
                    </div>

                    <div className="iihs-kpi-card rounded-lg border border-rule-grey/45 bg-white p-3.5">
                      <p className="text-xs font-medium text-ink/60">Media Lab vs Campus</p>
                      <div className="mt-1.5 space-y-1 font-mono text-xs tabular-nums text-ink">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-sans text-ink/65">Media Lab</span>
                          <span>
                            {formatTb(summary.media_lab_utilised_tb)} / {formatTb(summary.media_lab_capacity_tb)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-sans text-ink/65">Campus</span>
                          <span>
                            {formatTb(summary.campus_utilised_tb)} / {formatTb(summary.campus_capacity_tb)}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="iihs-kpi-card rounded-lg border border-rule-grey/45 bg-white p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-medium text-ink/60">Drive Health</p>
                        <button
                          type="button"
                          onClick={() => {
                            setSubTab("drives");
                            setAnomaliesOnly((prev) => !prev);
                          }}
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
                            anomalies.length > 0
                              ? "border-brick/45 bg-brick/10 text-brick hover:bg-brick/15"
                              : "border-rule-grey/50 bg-sand-light text-ink/70 hover:bg-warm-sand"
                          }`}
                        >
                          <AlertTriangle aria-hidden="true" className="size-3" />
                          {anomalies.length} {anomalies.length === 1 ? "issue" : "issues"}
                        </button>
                      </div>
                      <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-xs tabular-nums">
                        <span className="text-ink/75">Good: {summary.health_counts.Good}</span>
                        <span className="text-ink/75">OK: {summary.health_counts.OK}</span>
                        <span className={summary.health_counts.Critical > 0 ? "font-semibold text-brick" : "text-ink/65"}>
                          Critical: {summary.health_counts.Critical}
                        </span>
                        <span className={summary.health_counts.Dead > 0 ? "font-semibold text-brick" : "text-ink/65"}>
                          Dead: {summary.health_counts.Dead}
                        </span>
                      </div>
                    </div>
                  </div>
                </section>
              ) : null}

              {/* 4-Tab Bar: Drives | Field SSDs | Equipment | Duplicates */}
              <div
                role="tablist"
                aria-label="Inventory views"
                className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-grey/45 bg-white px-4 sm:px-6"
              >
                <div className="flex flex-wrap items-stretch gap-1">
                  {(
                    [
                      { key: "drives", label: "Drives", count: drives.length },
                      { key: "ssds", label: "Field SSDs", count: ssds.length || summary.ssd_count },
                      { key: "equipment", label: "Equipment", count: null },
                      {
                        key: "duplicates",
                        label: "Duplicates",
                        count: duplicateSummary?.duplicate_group_count ?? 0,
                      },
                    ] as const
                  ).map((tab) => {
                    const active = subTab === tab.key;
                    return (
                      <button
                        key={tab.key}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setSubTab(tab.key)}
                        className={`relative inline-flex h-11 items-center gap-2 px-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brick ${
                          active ? "text-brick" : "text-ink/65 hover:text-ink"
                        }`}
                      >
                        <span>{tab.label}</span>
                        {tab.count !== null ? (
                          <span
                            className={`rounded-full px-1.5 py-0.5 font-mono text-[11px] tabular-nums ${
                              active ? "bg-warm-sand text-brick" : "bg-sand-light text-ink/65"
                            }`}
                          >
                            {tab.count}
                          </span>
                        ) : null}
                        {active ? <span className="absolute inset-x-3 bottom-0 h-0.5 bg-brick" /> : null}
                      </button>
                    );
                  })}
                </div>

                <Button
                  type="button"
                  variant="ghost"
                  size="small"
                  className="h-8 text-xs text-ink/70"
                  onClick={() => {
                    void overviewQuery.refetch();
                    void ssdsQuery.refetch();
                    void duplicatesQuery.refetch();
                    void queryClient.invalidateQueries({ queryKey: ["catalog-equipment"] });
                  }}
                >
                  <RefreshCw
                    aria-hidden="true"
                    className={`size-3.5 ${
                      overviewQuery.isFetching || ssdsQuery.isFetching || duplicatesQuery.isFetching
                        ? "animate-spin"
                        : ""
                    }`}
                  />
                  Refresh
                </Button>
              </div>

              {/* Tab Content */}
              <div className="min-h-0 flex-1 overflow-auto bg-white p-4 sm:p-6">
                <div key={subTab} className="iihs-panel-enter">
                {subTab === "drives" ? (
                  isEmptyDrives ? (
                    <div className="grid place-items-center px-6 py-14 text-center">
                      <div className="flex max-w-lg flex-col items-center">
                        <ArchiveHairline surface="white" className="w-56" />
                        <p className="mt-6 text-xs font-semibold text-brick">IIHS Physical Media Ledger</p>
                        <h2 className="mt-2 font-serif text-2xl font-normal tracking-[-0.02em] text-ink">
                          Import the IIHS Drive Inventory workbook
                        </h2>
                        <p className="mt-3 text-sm leading-6 text-ink/65">
                          Upload the master <code className="font-mono text-xs text-ink">.xlsx</code> spreadsheet
                          containing the Overview, per-drive sheets, and Field SSD Allocation ledger.
                        </p>
                        {canEdit ? (
                          <Button
                            type="button"
                            className="mt-6"
                            disabled={importMutation.isPending}
                            onClick={() => fileInputRef.current?.click()}
                          >
                            <Upload aria-hidden="true" className="size-4" />
                            {importMutation.isPending ? "Importing workbook…" : "Import Excel (.xlsx)"}
                          </Button>
                        ) : (
                          <p className="mt-5 rounded-md border border-rule-grey/45 bg-sand-light/80 px-4 py-2.5 text-xs text-ink/70">
                            Read-only access. Ask an Archive Operator or Administrator to import the initial workbook.
                          </p>
                        )}
                      </div>
                    </div>
                  ) : (
                    <DrivesTable
                      drives={drives}
                      anomalies={anomalies}
                      canEdit={canEdit}
                      selectedDriveId={selectedDriveId}
                      savingDriveId={
                        updateDriveMutation.isPending ? (updateDriveMutation.variables?.driveId ?? null) : null
                      }
                      anomaliesOnly={anomaliesOnly}
                      onToggleAnomaliesOnly={() => setAnomaliesOnly((prev) => !prev)}
                      onSelectDrive={(driveId) => setSelectedDriveId(driveId)}
                      onUpdateDrive={(driveId, patch) => updateDriveMutation.mutate({ driveId, patch })}
                    />
                  )
                ) : subTab === "ssds" ? (
                  <SsdsTable
                    ssds={ssds}
                    loading={ssdsQuery.isLoading}
                    canEdit={canEdit}
                    savingSsdId={updateSsdMutation.isPending ? (updateSsdMutation.variables?.ssdId ?? null) : null}
                    onSave={(ssdId, patch) => updateSsdMutation.mutate({ ssdId, patch })}
                  />
                ) : subTab === "equipment" ? (
                  <EquipmentPanel
                    canEdit={canEdit}
                    onInspectDrive={(driveId) => setSelectedDriveId(driveId)}
                  />
                ) : (
                  <DuplicatesPanel
                    loading={duplicatesQuery.isLoading}
                    error={duplicatesQuery.error instanceof Error ? duplicatesQuery.error.message : null}
                    data={duplicatesQuery.data}
                    onInspectDrive={(driveId) => setSelectedDriveId(driveId)}
                    onRetry={() => void duplicatesQuery.refetch()}
                  />
                )}
                </div>
              </div>
            </>
          ) : null}
        </div>
      </section>

      {selectedDriveId !== null ? (
        <DriveDetailDrawer
          driveId={selectedDriveId}
          canEdit={canEdit}
          loading={driveDetailQuery.isLoading}
          error={driveDetailQuery.error instanceof Error ? driveDetailQuery.error.message : null}
          drive={driveDetailQuery.data?.drive ?? drives.find((d) => d.id === selectedDriveId) ?? null}
          folders={driveDetailQuery.data?.folders ?? []}
          anomalies={driveDetailQuery.data?.anomalies ?? []}
          projects={projects}
          savingDrive={updateDriveMutation.isPending}
          onClose={() => setSelectedDriveId(null)}
          onSaveDrive={(patch) => updateDriveMutation.mutate({ driveId: selectedDriveId, patch })}
          onUpdateFolder={(folderId, patch) => updateFolderMutation.mutate({ folderId, patch })}
        />
      ) : null}
    </main>
  );
}
