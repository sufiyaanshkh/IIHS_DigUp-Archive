"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  AudioLines,
  ChevronRight,
  Code2,
  Database,
  FileText,
  Folder,
  FolderOpen,
  HardDrive,
  Image as ImageIcon,
  RefreshCw,
  SlidersHorizontal,
  Users,
  Video,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { settingsApi } from "@/lib/settings-api";
import { SessionActions } from "@/components/auth/session-actions";
import { authApi } from "@/lib/auth-api";
import { facesApi } from "@/lib/faces-api";
import { PeoplePanel } from "@/components/settings/people-panel";
import type { IndexingStatus } from "@/lib/archive-types";
import type {
  BrowseResult,
  CodeSettings,
  ConfiguredFolder,
  FolderSettings,
  SettingsData,
  StorageInfo,
  StorageVolume,
} from "@/lib/settings-types";

type IndexingRootSummary = NonNullable<IndexingStatus["roots"]>[number];
type FolderKind = "image" | "screenshot" | "document" | "audio" | "video" | "code";
const FOLDER_KIND_ORDER: FolderKind[] = ["image", "screenshot", "document", "audio", "video", "code"];

function summarizeFolder(folder: { available: boolean }, summary?: IndexingRootSummary) {
  const notConnected = !folder.available || summary?.missing === true;
  if (!summary) {
    return {
      notConnected,
      headline: notConnected ? "Kept for when it's back" : "Not indexed yet",
      detail: null as string | null,
      kindCounts: [] as Array<{ kind: FolderKind; count: number }>,
    };
  }
  const total = Math.max(summary.files, summary.indexed + summary.pending + summary.failed);
  const parts: string[] = [];
  if (summary.failed > 0) parts.push(`${summary.failed.toLocaleString("en-US")} couldn't be read`);
  if (summary.pending > 0) parts.push(`${summary.pending.toLocaleString("en-US")} waiting`);
  if (summary.unfinished > 0) parts.push(`${summary.unfinished.toLocaleString("en-US")} finishing`);
  if (summary.skipped > 0) parts.push(`${summary.skipped.toLocaleString("en-US")} not read`);
  const rawKinds = summary.kinds ?? {};
  const kindCounts = FOLDER_KIND_ORDER
    .map((kind) => ({ kind, count: Number(rawKinds[kind] ?? 0) }))
    .filter((entry) => entry.count > 0);
  return {
    notConnected,
    headline: notConnected
      ? "Kept for when it's back"
      : `${summary.indexed.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} indexed`,
    detail: parts.length ? parts.join(", ") : null,
    kindCounts,
  };
}

type Tab = "general" | "folders" | "people" | "code" | "storage";
const tabs: Array<{ id: Exclude<Tab, "people">; label: string }> = [
  { id: "general", label: "General" },
  { id: "folders", label: "Folders" },
  { id: "code", label: "Code" },
  { id: "storage", label: "Storage" },
];

const tabIcon: Record<Tab, typeof SlidersHorizontal> = {
  general: SlidersHorizontal,
  folders: FolderOpen,
  people: Users,
  code: Code2,
  storage: Database,
};

function bytes(value: number | null | undefined): string {
  if (value == null) return "Unavailable";
  if (value < 1024) return `${value} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(size >= 10 ? 0 : 1)} ${units[unit]}`;
}

export function SettingsShell() {
  const [tab, setTab] = useState<Tab>("general");
  const [data, setData] = useState<SettingsData | null>(null);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [volumes, setVolumes] = useState<StorageVolume[]>([]);
  const [indexing, setIndexing] = useState<IndexingStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [picker, setPicker] = useState<{ section: "folders" | "code"; action: "root" | "exclude" | "enroll"; rootId?: string } | null>(null);
  const [peopleEnabled, setPeopleEnabled] = useState(false);
  const [enrollmentSelection, setEnrollmentSelection] = useState<{ rootId: string; relativePath: string } | null>(null);
  const visibleTabs: Array<{ id: Tab; label: string }> = peopleEnabled
    ? [...tabs.slice(0, 2), { id: "people", label: "People" }, ...tabs.slice(2)]
    : tabs;
  const selectionHandled = useCallback(() => setEnrollmentSelection(null), []);

  const loadSettings = useCallback(async () => {
    return settingsApi.all();
  }, []);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const settings = await loadSettings();
      setData(settings);
      const [locations, storageInfo, codeInfo, indexInfo] = await Promise.allSettled([
        settingsApi.volumes(),
        settingsApi.storage(),
        settingsApi.code(),
        settingsApi.indexingStatus ? settingsApi.indexingStatus() : Promise.resolve(null),
      ]);
      if (locations.status === "fulfilled") setVolumes(locations.value.volumes);
      if (storageInfo.status === "fulfilled") setStorage(storageInfo.value);
      else setStorage(null);
      if (codeInfo.status === "fulfilled") {
        setData((current) => (current ? { ...current, code: codeInfo.value } : current));
      }
      if (indexInfo.status === "fulfilled") setIndexing(indexInfo.value);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Settings could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [loadSettings]);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const settings = await loadSettings();
        if (active) setData(settings);
        if (active) setLoading(false);
        const [locations, storageInfo, codeInfo, indexInfo] = await Promise.allSettled([
          settingsApi.volumes(),
          settingsApi.storage(),
          settingsApi.code(),
          settingsApi.indexingStatus ? settingsApi.indexingStatus() : Promise.resolve(null),
        ]);
        if (active && locations.status === "fulfilled") setVolumes(locations.value.volumes);
        if (active) setStorage(storageInfo.status === "fulfilled" ? storageInfo.value : null);
        if (active && indexInfo.status === "fulfilled") setIndexing(indexInfo.value);
        if (active && codeInfo.status === "fulfilled") {
          setData((current) => (current ? { ...current, code: codeInfo.value } : current));
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "Settings could not be loaded.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; };
  }, [loadSettings]);

  useEffect(() => {
    let active = true;
    authApi.session()
      .then(async (session) => {
        if (!["SUPER_ADMIN", "ADMIN"].includes(session.role)) return;
        const status = await facesApi.status();
        if (active && status.enabled) setPeopleEnabled(true);
      })
      .catch(() => {
        if (active) setPeopleEnabled(false);
      });
    return () => { active = false; };
  }, []);

  async function change(
    operation: () => Promise<unknown>,
    message = "Saved. The next indexing run will use this configuration.",
  ) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await operation();
      const updated = await loadSettings();
      setData(updated);
      setNotice(message);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The setting could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  async function selectDirectory(directoryRef: string) {
    if (!picker) return;
    const current = picker;
    setPicker(null);
    const operation = current.action === "root"
      ? () => settingsApi.addRoot(current.section, directoryRef)
      : () => settingsApi.addExclusion(current.section, directoryRef);
    await change(operation);
  }

  function selectEnrollmentRoot(rootId: string, relativePath: string) {
    setPicker(null);
    setEnrollmentSelection({ rootId, relativePath });
  }

  async function selectNativeRoots() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await settingsApi.addNativeRoots();
      if (!result.cancelled) {
        setData((current) => (current ? { ...current, folders: result.folders } : current));
        setNotice("Saved. The next indexing run will use this configuration.");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The native folder chooser could not be opened.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-sand-light p-2 sm:p-4">
      <section className="mx-auto flex min-h-[calc(100dvh-16px)] w-full max-w-[1440px] flex-col overflow-hidden rounded-xl border border-rule-grey/60 bg-white shadow-[0_12px_40px_rgba(34,34,34,0.08)] sm:min-h-[calc(100dvh-32px)]">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-rule-grey/45 bg-warm-sand/55 px-5 py-4 sm:px-8">
          <div className="min-w-0">
            <Link
              href="/archive"
              className="inline-flex items-center gap-2 text-xs font-medium text-ink/65 transition-colors hover:text-brick focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
            >
              <ArrowLeft aria-hidden="true" className="size-4" strokeWidth={1.6} />
              Back to archive
            </Link>
            <h1 className="mt-2 font-serif text-2xl font-medium tracking-tight text-ink">Settings</h1>
            <p className="mt-1 text-sm text-ink/65">
              Archive sources, indexing preferences, and local storage
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="small" disabled={loading || busy} onClick={() => void refresh()}>
              <RefreshCw aria-hidden="true" className="size-4" strokeWidth={1.6} />
              Refresh
            </Button>
            <SessionActions />
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[232px_minmax(0,1fr)]">
          <aside className="border-b border-rule-grey/40 bg-sand-light/65 lg:border-r lg:border-b-0">
            <div
              className="flex gap-1 overflow-x-auto px-4 py-2 lg:flex-col lg:gap-1 lg:p-4"
              role="tablist"
              aria-label="Settings sections"
            >
              {visibleTabs.map((item) => {
                const Icon = tabIcon[item.id];
                const isActive = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setTab(item.id)}
                    className={`relative flex h-10 shrink-0 items-center gap-2.5 rounded-md px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick lg:w-full ${
                      isActive
                        ? "bg-white font-semibold text-brick shadow-[0_1px_2px_rgba(34,34,34,0.06)] ring-1 ring-rule-grey/45"
                        : "font-medium text-ink/70 hover:bg-warm-sand/70 hover:text-ink"
                    }`}
                  >
                    <Icon aria-hidden="true" className={`size-4 shrink-0 ${isActive ? "text-brick" : "text-ink/55"}`} strokeWidth={1.6} />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </aside>

          <div className="flex min-w-0 flex-1 flex-col bg-white">
            {(error || notice) && (
              <div
                role={error ? "alert" : "status"}
                className={`mx-5 mt-5 rounded-md border px-4 py-3 text-xs leading-5 sm:mx-8 ${
                  error
                    ? "border-brick/30 bg-brick/5 text-brick"
                    : "border-emerald-800/20 bg-emerald-50/70 text-emerald-900"
                }`}
              >
                {error ?? notice}
              </div>
            )}

            {loading ? (
              <div className="p-8 text-sm text-ink/60">Loading settings…</div>
            ) : !data ? (
              <div className="p-8 text-sm text-ink/60">Settings are unavailable.</div>
            ) : (
              <div role="tabpanel" className="w-full max-w-4xl flex-1 overflow-y-auto px-5 py-6 sm:px-8 sm:py-8">
                {tab === "general" && <GeneralPanel settings={data.general} indexing={indexing} />}
                {tab === "folders" && (
                  <FoldersPanel
                    settings={data.folders}
                    volumes={volumes}
                    indexing={indexing}
                    busy={busy}
                    onChange={change}
                    onBrowseRoot={() => void selectNativeRoots()}
                    onBrowseExclusion={(rootId) => setPicker({ section: "folders", action: "exclude", rootId })}
                  />
                )}
                {tab === "people" && peopleEnabled && (
                  <PeoplePanel
                    onBrowseRoot={() => setPicker({ section: "folders", action: "enroll" })}
                    selection={enrollmentSelection}
                    onSelectionHandled={selectionHandled}
                  />
                )}
                {tab === "code" && (
                  <CodePanel
                    settings={data.code}
                    busy={busy}
                    onChange={change}
                    onBrowseRoot={() => setPicker({ section: "code", action: "root" })}
                    onBrowseExclusion={(rootId) => setPicker({ section: "code", action: "exclude", rootId })}
                  />
                )}
                {tab === "storage" && <StoragePanel storage={storage} />}
              </div>
            )}
          </div>
        </div>
      </section>
      {picker && (
        <DirectoryPicker
          picker={picker}
          onClose={() => setPicker(null)}
          onSelect={selectDirectory}
          onSelectEnrollment={selectEnrollmentRoot}
        />
      )}
    </main>
  );
}

function Panel({
  title,
  detail,
  action,
  children,
}: {
  title: string;
  detail?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="mb-6 overflow-hidden rounded-lg border border-rule-grey/45 bg-white last:mb-0">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-rule-grey/35 bg-sand-light/45 px-5 py-4">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-ink">{title}</h2>
          {detail && <p className="mt-1 text-xs leading-5 text-ink/60">{detail}</p>}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      <div className="px-5 py-4">{children}</div>
    </section>
  );
}

function GeneralPanel({ settings, indexing }: { settings: SettingsData["general"]; indexing: IndexingStatus | null }) {
  const active = indexing?.sync_available === true;
  return (
    <Panel
      title="Indexing"
      detail={
        active
          ? "Guarded automatic indexing is enabled. Adding a folder or inserting new files triggers indexing with pre-index SQLite snapshots and a >5% deletion safety guard."
          : "Web indexing is disabled because incomplete folder enumeration can remove indexed records."
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-ink">Current behavior</p>
          <p className="mt-1 text-xs leading-5 text-ink/60">
            {active
              ? "Automatic folder watcher and guarded indexing are active."
              : "No indexing or background watcher is started by the web adapter."}
          </p>
        </div>
        <span
          className={`inline-flex items-center rounded-md border px-2.5 py-1 text-xs font-medium ${
            active
              ? "border-emerald-800/20 bg-emerald-50/80 text-emerald-900"
              : "border-rule-grey/45 bg-sand-light text-ink/75"
          }`}
        >
          {active ? "Active" : settings.indexing_behavior}
        </span>
      </div>
    </Panel>
  );
}

const folderKindIcon: Record<FolderKind, typeof ImageIcon> = {
  image: ImageIcon,
  screenshot: ImageIcon,
  document: FileText,
  audio: AudioLines,
  video: Video,
  code: Code2,
};

function LocationList({
  title,
  empty,
  items,
  summaries,
  onRemove,
  disabled,
  confirmRootRemoval = false,
}: {
  title: string;
  empty: string;
  items: ConfiguredFolder[];
  summaries?: IndexingRootSummary[];
  onRemove: (id: string) => void;
  disabled: boolean;
  confirmRootRemoval?: boolean;
}) {
  return (
    <div>
      <h3 className="mb-2 text-xs font-medium text-ink/60">{title}</h3>
      {items.length === 0 ? (
        <p className="rounded-md border border-rule-grey/30 bg-sand-light/60 px-4 py-3 text-xs text-ink/60">{empty}</p>
      ) : (
        <ul className="divide-y divide-rule-grey/30 rounded-md border border-rule-grey/40 bg-white">
          {items.map((item, index) => {
            const summary = summaries?.[index];
            const formatted = summaries ? summarizeFolder(item, summary) : null;
            return (
              <li key={item.id} className="flex items-start justify-between gap-4 px-4 py-3">
                <div className="flex min-w-0 items-start gap-3">
                  <Folder aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-brick/80" strokeWidth={1.6} />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-medium text-ink">{item.name}</p>
                      {formatted?.notConnected ? (
                        <span className="rounded border border-amber-800/25 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-950">
                          Not connected
                        </span>
                      ) : null}
                    </div>
                    <p
                      title={`${item.location}${item.relative_path !== "." ? ` / ${item.relative_path}` : ""}`}
                      className="mt-0.5 truncate font-mono text-xs text-ink/60"
                    >
                      {item.location}
                      {item.relative_path !== "." ? ` / ${item.relative_path}` : ""}
                    </p>
                    {formatted?.kindCounts.length ? (
                      <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-ink/65">
                        {formatted.kindCounts.map(({ kind, count }) => {
                          const KindIcon = folderKindIcon[kind];
                          return (
                            <span key={kind} className="inline-flex items-center gap-1 tabular-nums" title={kind}>
                              <KindIcon aria-hidden="true" className="size-3.5 text-ink/50" strokeWidth={1.6} />
                              <span>{count.toLocaleString("en-US")}</span>
                            </span>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  {formatted ? (
                    <div className="text-right tabular-nums">
                      <p className={`text-xs font-medium ${formatted.notConnected ? "text-ink/70" : "text-ink"}`}>
                        {formatted.headline}
                      </p>
                      {formatted.detail ? (
                        <p className="mt-0.5 text-xs text-ink/55">{formatted.detail}</p>
                      ) : null}
                    </div>
                  ) : (
                    <span className={`text-xs font-medium ${item.available ? "text-emerald-800" : "text-brick"}`}>
                      {item.available ? "Available" : "Disconnected"}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      if (
                        confirmRootRemoval
                        && !window.confirm(
                          `Remove "${item.name}" from the configured roots? Search visibility changes immediately. Exclusions without a remaining root are also removed, and an external indexing run may remove index records. Source files are not deleted.`,
                        )
                      ) return;
                      onRemove(item.id);
                    }}
                    aria-label={`Remove ${item.name}`}
                    className="grid size-8 place-items-center rounded-md text-ink/50 transition-colors hover:bg-sand-light hover:text-brick focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick disabled:opacity-40"
                  >
                    <X aria-hidden="true" className="size-4" strokeWidth={1.6} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function FoldersPanel({
  settings,
  volumes,
  indexing,
  busy,
  onChange,
  onBrowseRoot,
  onBrowseExclusion,
}: {
  settings: FolderSettings;
  volumes: StorageVolume[];
  indexing: IndexingStatus | null;
  busy: boolean;
  onChange: (operation: () => Promise<unknown>, message?: string) => Promise<void>;
  onBrowseRoot: () => void;
  onBrowseExclusion: (rootId: string) => void;
}) {
  const [extension, setExtension] = useState("");
  async function addExtension(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = extension.trim();
    if (!value) return;
    await onChange(() => settingsApi.extensions([...settings.excluded_extensions, value]));
    setExtension("");
  }
  const mounted = volumes.filter((volume) => volume.kind === "mounted");
  const totalIndexed = indexing?.roots?.reduce((sum, root) => sum + root.indexed, 0) ?? 0;
  return (
    <>
      <Panel
        title="Connected locations"
        detail="Mounted drives are listed for selection only. DigUp indexes folders you explicitly add below."
      >
        {mounted.length === 0 ? (
          <p className="text-xs text-ink/60">
            No mounted volumes are listed. Use Add a folder to choose an accessible location.
          </p>
        ) : (
          <ul className="divide-y divide-rule-grey/30">
            {mounted.map((volume) => (
              <li key={volume.ref} className="flex flex-wrap items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                <div className="flex items-center gap-2.5">
                  <HardDrive aria-hidden="true" className="size-4 text-brick" strokeWidth={1.6} />
                  <span className="text-sm font-medium text-ink">{volume.name}</span>
                </div>
                <span className="font-mono text-xs text-ink/60 tabular-nums">
                  {volume.available
                    ? `${bytes(volume.free_bytes)} free of ${bytes(volume.capacity_bytes)}`
                    : "Disconnected"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel
        title="Folders to index"
        detail="Configured roots are saved immediately and indexed automatically. Disconnected roots are kept for when they return."
        action={
          indexing?.roots?.length ? (
            <span className="font-mono text-xs font-medium text-ink/70 tabular-nums">
              {totalIndexed.toLocaleString("en-US")} files indexed
            </span>
          ) : null
        }
      >
        <LocationList
          title="Included roots"
          empty="No folders selected yet."
          items={settings.roots}
          summaries={indexing?.roots}
          disabled={busy}
          confirmRootRemoval
          onRemove={(id) => void onChange(() => settingsApi.removeRoot("folders", id))}
        />
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <Button type="button" size="small" disabled={busy} onClick={onBrowseRoot}>
            Add a folder
          </Button>
        </div>
      </Panel>

      <Panel
        title="Excluded folders"
        detail="Exclusions must be inside an included root. They take effect on the next indexing run."
      >
        <LocationList
          title="Skipped folders"
          empty="No folder exclusions."
          items={settings.excluded_folders}
          disabled={busy}
          onRemove={(id) => void onChange(() => settingsApi.removeExclusion("folders", id))}
        />
        {settings.roots.length > 0 ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {settings.roots.map((root) => (
              <Button
                key={root.id}
                type="button"
                variant="outline"
                size="small"
                disabled={busy}
                onClick={() => onBrowseExclusion(root.id)}
              >
                Exclude within {root.name}
              </Button>
            ))}
          </div>
        ) : (
          <p className="mt-3 text-xs text-ink/55">Add an included root before choosing exclusions.</p>
        )}
      </Panel>

      <Panel
        title="Excluded file types"
        detail="Add extensions one at a time. Values are case-insensitive; examples: .tmp, .log, .cache."
      >
        <div className="mb-4 flex flex-wrap gap-2">
          {settings.excluded_extensions.length ? (
            settings.excluded_extensions.map((item) => (
              <span
                key={item}
                className="inline-flex items-center gap-1.5 rounded-md border border-rule-grey/45 bg-sand-light px-2.5 py-1 font-mono text-xs text-ink"
              >
                .{item}
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Remove .${item}`}
                  onClick={() =>
                    void onChange(() =>
                      settingsApi.extensions(settings.excluded_extensions.filter((value) => value !== item)),
                    )
                  }
                  className="grid size-4 place-items-center rounded text-ink/55 transition-colors hover:text-brick focus-visible:outline-2 focus-visible:outline-brick disabled:opacity-40"
                >
                  <X className="size-3" aria-hidden="true" strokeWidth={1.8} />
                </button>
              </span>
            ))
          ) : (
            <p className="text-xs text-ink/55">No additional file types are excluded.</p>
          )}
        </div>
        <form onSubmit={(event) => void addExtension(event)} className="flex flex-col gap-2 sm:flex-row">
          <label className="sr-only" htmlFor="excluded-extension">
            File extension
          </label>
          <input
            id="excluded-extension"
            value={extension}
            onChange={(event) => setExtension(event.target.value)}
            placeholder=".tmp"
            className="h-10 min-w-0 flex-1 rounded-md border border-rule-grey/60 bg-white px-3 font-mono text-sm text-ink outline-none transition-colors focus:border-brick focus:ring-2 focus:ring-brick/15"
          />
          <Button type="submit" variant="outline" size="small" disabled={busy || !extension.trim()}>
            Add extension
          </Button>
        </form>
      </Panel>
    </>
  );
}

function CodePanel({
  settings,
  busy,
  onChange,
  onBrowseRoot,
  onBrowseExclusion,
}: {
  settings: CodeSettings;
  busy: boolean;
  onChange: (operation: () => Promise<unknown>, message?: string) => Promise<void>;
  onBrowseRoot: () => void;
  onBrowseExclusion: (rootId: string) => void;
}) {
  return (
    <>
      <Panel
        title="Code indexing"
        detail="The original DigUp CLI supports separate code roots, exclusions, and a code index."
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-ink">
              Indexing {settings.indexing_available ? "available" : "unavailable"}
            </p>
            <p className="mt-1 font-mono text-xs text-ink/60 tabular-nums">
              {settings.index.files.toLocaleString("en-US")} code files,{" "}
              {settings.index.vectors.toLocaleString("en-US")} vectors, {settings.index.state}
            </p>
          </div>
          <span className="rounded-md border border-rule-grey/45 bg-sand-light px-2.5 py-1 text-xs font-medium text-ink/70">
            Separate code index
          </span>
        </div>
      </Panel>

      <Panel
        title="Code folders"
        detail="These settings configure code search. Web indexing is disabled; selecting a folder does not start indexing."
      >
        <LocationList
          title="Included code roots"
          empty="No code folders selected."
          items={settings.roots}
          disabled={busy}
          confirmRootRemoval
          onRemove={(id) => void onChange(() => settingsApi.removeRoot("code", id))}
        />
        <div className="mt-4">
          <Button type="button" size="small" disabled={busy} onClick={onBrowseRoot}>
            Add a code folder
          </Button>
        </div>
      </Panel>

      <Panel title="Excluded code folders" detail="Code exclusions are validated against the selected code roots.">
        <LocationList
          title="Skipped code folders"
          empty="No code exclusions."
          items={settings.excluded_folders}
          disabled={busy}
          onRemove={(id) => void onChange(() => settingsApi.removeExclusion("code", id))}
        />
        {settings.roots.length > 0 ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {settings.roots.map((root) => (
              <Button
                key={root.id}
                type="button"
                variant="outline"
                size="small"
                disabled={busy}
                onClick={() => onBrowseExclusion(root.id)}
              >
                Exclude within {root.name}
              </Button>
            ))}
          </div>
        ) : null}
      </Panel>

      <Panel
        title="Search and editor"
        detail="Code search uses DigUp's separate code index. The editor preference belongs to the DigUp desktop app."
      >
        <p className="text-xs leading-5 text-ink/70">{settings.search_note}</p>
        <p className="mt-3 border-t border-rule-grey/30 pt-3 text-xs leading-5 text-ink/60">{settings.editor.note}</p>
      </Panel>
    </>
  );
}

function StoragePanel({ storage }: { storage: StorageInfo | null }) {
  if (!storage) {
    return (
      <Panel title="Storage status">
        <p className="text-xs text-ink/60">Storage information is not available from the backend.</p>
      </Panel>
    );
  }
  return (
    <>
      <Panel title="Archive index" detail="The browser shows a safe label rather than a server filesystem path.">
        <dl className="divide-y divide-rule-grey/25">
          <InfoRow label="Location" value={storage.index.location} />
          <InfoRow label="Total database size" value={bytes(storage.index.size_bytes)} mono />
          <InfoRow label="Archive index" value={bytes(storage.index.archive_size_bytes)} mono />
          <InfoRow label="Code index" value={bytes(storage.index.code_size_bytes)} mono />
          <InfoRow label="Free space on index volume" value={bytes(storage.index.free_bytes)} mono />
          <InfoRow label="Files" value={storage.index.database_files.join(", ")} mono />
        </dl>
      </Panel>
      <Panel
        title={storage.models.name}
        detail="The original EmbeddingGemma 2 Q8_0 model and media projector remain configured by the backend."
      >
        <dl className="divide-y divide-rule-grey/25">
          <InfoRow label="Location" value={storage.models.location} />
          {storage.models.files.map((file) => (
            <InfoRow
              key={file.name}
              label={file.name}
              value={
                file.available
                  ? `${bytes(file.size_bytes)}, available`
                  : `Missing (expected ${bytes(file.expected_bytes)})`
              }
              mono
            />
          ))}
          <InfoRow
            label="Model files"
            value={storage.models.all_available ? "Available" : "One or more files missing"}
          />
          <InfoRow
            label="Search encoder"
            value={
              storage.models.runtime_state === "stopped"
                ? "Stopped (loads when meaning search needs it)"
                : storage.models.runtime_state
            }
          />
        </dl>
      </Panel>
      <p className="px-1 text-xs leading-5 text-ink/55">
        Model download, replacement, and storage relocation are not available in this browser adapter.
      </p>
    </>
  );
}

function InfoRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
      <dt className="text-xs text-ink/60">{label}</dt>
      <dd className={`text-right text-xs font-medium text-ink tabular-nums ${mono ? "font-mono" : ""}`}>
        {value}
      </dd>
    </div>
  );
}

function DirectoryPicker({
  picker,
  onClose,
  onSelect,
  onSelectEnrollment,
}: {
  picker: { section: "folders" | "code"; action: "root" | "exclude" | "enroll"; rootId?: string };
  onClose: () => void;
  onSelect: (directoryRef: string) => void;
  onSelectEnrollment: (rootId: string, relativePath: string) => void;
}) {
  const [volumes, setVolumes] = useState<StorageVolume[]>([]);
  const [volumeRef, setVolumeRef] = useState("");
  const [volumeName, setVolumeName] = useState("");
  const [browse, setBrowse] = useState<BrowseResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const openVolume = useCallback(async (ref: string, name: string) => {
    setLoading(true);
    setError(null);
    setVolumeRef(ref);
    setVolumeName(name);
    try {
      setBrowse(await settingsApi.browse({ volume_ref: ref }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "This location could not be opened.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function initialize() {
      setLoading(true);
      try {
        if (picker.rootId) {
          const directory = await settingsApi.browse({ root_id: picker.rootId, section: picker.section });
          if (active) {
            setBrowse(directory);
            setVolumeName(directory.current.name);
          }
        } else {
          const result = await settingsApi.volumes();
          if (!active) return;
          const available = result.volumes.filter((item) => item.available);
          setVolumes(result.volumes);
          if (available[0]) await openVolume(available[0].ref, available[0].name);
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "Locations could not be loaded.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void initialize();
    return () => { active = false; };
  }, [openVolume, picker.rootId, picker.section]);

  async function navigate(ref: string) {
    setLoading(true);
    setError(null);
    try {
      setBrowse(await settingsApi.browse({ directory_ref: ref, section: picker.section }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "This folder could not be opened.");
    } finally {
      setLoading(false);
    }
  }

  const title =
    picker.action === "enroll"
      ? "Choose an enrollment folder"
      : picker.action === "root"
        ? picker.section === "code"
          ? "Add a code folder"
          : "Add an indexing folder"
        : "Exclude a folder";

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="folder-picker-title"
        className="flex max-h-[min(760px,92dvh)] w-full max-w-[560px] flex-col overflow-hidden rounded-xl border border-rule-grey/60 bg-white shadow-[0_20px_60px_rgba(34,34,34,0.22)]"
      >
        <header className="flex items-start justify-between gap-4 border-b border-rule-grey/40 bg-warm-sand/55 px-5 py-4">
          <div>
            <h2 id="folder-picker-title" className="text-base font-semibold text-ink">
              {title}
            </h2>
            <p className="mt-1 text-xs text-ink/60">
              Choose a folder on a connected location. File paths stay on this machine.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close folder picker"
            onClick={onClose}
            className="grid size-8 place-items-center rounded-md text-ink/60 transition-colors hover:bg-warm-sand hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
          >
            <X className="size-4" aria-hidden="true" strokeWidth={1.6} />
          </button>
        </header>

        {!picker.rootId && (
          <div className="border-b border-rule-grey/35 px-5 py-3">
            <label htmlFor="storage-volume" className="mb-1.5 block text-xs font-medium text-ink/70">
              Connected location
            </label>
            <select
              id="storage-volume"
              value={volumeRef}
              onChange={(event) => {
                const item = volumes.find((volume) => volume.ref === event.target.value);
                if (item) void openVolume(item.ref, item.name);
              }}
              className="h-10 w-full rounded-md border border-rule-grey/60 bg-white px-3 text-sm text-ink outline-none transition-colors focus:border-brick focus:ring-2 focus:ring-brick/15"
            >
              {volumes.map((volume) => (
                <option key={volume.ref} value={volume.ref} disabled={!volume.available}>
                  {volume.name}
                  {volume.available ? "" : " (disconnected)"}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex items-center justify-between gap-3 border-b border-rule-grey/30 bg-sand-light/70 px-5 py-3">
            <div className="min-w-0">
              <p className="truncate text-xs font-medium text-ink">{volumeName || "Folder"}</p>
              <p className="truncate font-mono text-xs text-ink/55">
                {browse?.current.relative_path === "." ? "Location root" : browse?.current.relative_path}
              </p>
            </div>
            {browse?.parent_ref && (
              <Button
                type="button"
                variant="outline"
                size="small"
                disabled={loading}
                onClick={() => void navigate(browse.parent_ref!)}
              >
                Up one level
              </Button>
            )}
          </div>
          {error && (
            <p role="alert" className="mx-5 mt-3 rounded-md border border-brick/25 bg-brick/5 px-3 py-2 text-xs text-brick">
              {error}
            </p>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto p-2" aria-live="polite">
            {loading && <p className="px-3 py-4 text-xs text-ink/55">Loading folders…</p>}
            {!loading && browse?.entries.length === 0 && (
              <p className="px-3 py-4 text-xs text-ink/55">No eligible subfolders here.</p>
            )}
            {browse?.entries.map((entry) => (
              <button
                key={entry.ref}
                type="button"
                onClick={() => void navigate(entry.ref)}
                className="flex min-h-10 w-full items-center justify-between gap-3 rounded-md px-3 text-left text-sm text-ink transition-colors hover:bg-sand-light focus-visible:outline-2 focus-visible:outline-brick"
              >
                <span className="truncate">{entry.name}</span>
                <ChevronRight className="size-4 shrink-0 text-ink/45" aria-hidden="true" strokeWidth={1.6} />
              </button>
            ))}
            {browse?.truncated && (
              <p className="px-3 py-2 text-xs text-ink/55">
                Showing the first 250 folders. Open a subfolder to continue.
              </p>
            )}
          </div>
        </div>

        <footer className="flex flex-wrap justify-between gap-2 border-t border-rule-grey/40 bg-sand-light/40 px-5 py-4">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={!browse || loading || Boolean(error) || (picker.action === "enroll" && !volumeRef)}
            onClick={() => {
              if (!browse) return;
              if (picker.action === "enroll") onSelectEnrollment(volumeRef, browse.current.relative_path);
              else onSelect(browse.current.ref);
            }}
          >
            {picker.action === "enroll"
              ? "Use this folder"
              : picker.action === "root"
                ? "Add this folder"
                : "Exclude this folder"}
          </Button>
        </footer>
      </section>
    </div>
  );
}
