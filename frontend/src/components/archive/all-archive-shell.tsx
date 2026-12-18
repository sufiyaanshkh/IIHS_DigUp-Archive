"use client";

import dynamic from "next/dynamic";
import Image from "next/image";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Archive, AudioLines, CalendarRange, ChevronLeft, ChevronRight, FileText, FolderKanban, Grid2X2, Image as ImageIcon, List, MapPin, RefreshCw, Search, Settings, Users, Video } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArchiveApiError, archiveApi } from "@/lib/archive-api";
import { facesApi } from "@/lib/faces-api";
import { formatBytes, toArchiveResult, type ArchiveItem, type ImageMetadata, type MediaMetadata, type ResultKind } from "@/lib/archive-types";
import type { AuthenticatedUser } from "@/lib/server-session";
import { ArchiveSectionNav } from "@/components/archive/archive-section-nav";
import { PreviewPane } from "@/components/archive/preview-pane";
import { SessionActions } from "@/components/auth/session-actions";
import { ExploreShell } from "@/components/catalog/explore-shell";
import { ProjectsShell } from "@/components/catalog/projects-shell";
import { Button } from "@/components/ui/button";

const SplitText = dynamic(() => import("@/components/react-bits/SplitText"));

const typeOptions = [
  ["", "All types"], ["image", "Images"], ["screenshot", "Screenshots"],
  ["document", "Documents"], ["video", "Video"], ["audio", "Audio"],
] as const;
const stateOptions = [["", "All indexing states"], ["done", "Indexed"], ["partial", "Partial"], ["pending", "Processing"], ["failed", "Failed"], ["skipped", "Skipped"], ["unindexed", "Not indexed"], ["unknown", "Unknown"]] as const;
const fileIcons: Record<ResultKind, typeof ImageIcon> = { image: ImageIcon, screenshot: ImageIcon, document: FileText, video: Video, audio: AudioLines, code: FileText };

type View = "grid" | "list";
type BrowseTab = "folders" | "projects" | "timeline" | "places";
type Props = { user: AuthenticatedUser; initialSourceId: string | null; initialFolder: string };

function normalizeBrowseTab(value: string | null | undefined): BrowseTab {
  if (value === "projects" || value === "timeline" || value === "places") return value;
  return "folders";
}

export function AllArchiveShell({ user, initialSourceId, initialFolder }: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const activeTab = normalizeBrowseTab(searchParams?.get("tab"));
  const paramSource = searchParams?.get("source");
  const paramFolder = searchParams?.get("folder");
  const syncedSourceId = searchParams?.has("source")
    ? (paramSource && paramSource.length <= 64 ? paramSource : null)
    : initialSourceId;
  const syncedFolder = searchParams?.has("folder")
    ? (paramFolder && paramFolder.length <= 1024 ? paramFolder : ".")
    : initialFolder;
  const [sourceId, setSourceId] = useState<string | null>(syncedSourceId);
  const [folder, setFolder] = useState(syncedFolder);
  const [lastSyncedLocation, setLastSyncedLocation] = useState({ sourceId: syncedSourceId, folder: syncedFolder });
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [mediaType, setMediaType] = useState("");
  const [state, setState] = useState("");
  const [extension, setExtension] = useState("");
  const [sizeRange, setSizeRange] = useState("");
  const [modifiedAfter, setModifiedAfter] = useState<number | null>(null);
  const [modifiedRange, setModifiedRange] = useState("");
  const [sort, setSort] = useState("name");
  const [direction, setDirection] = useState("asc");
  const [view, setView] = useState<View>("grid");
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  if (lastSyncedLocation.sourceId !== syncedSourceId || lastSyncedLocation.folder !== syncedFolder) {
    setLastSyncedLocation({ sourceId: syncedSourceId, folder: syncedFolder });
    setSourceId(syncedSourceId);
    setFolder(syncedFolder);
    setOffset(0);
    setSelectedId(null);
  }
  const canManage = user.role === "SUPER_ADMIN" || user.role === "ADMIN" || user.role === "ARCHIVE_OPERATOR";
  const canManageUsers = user.role === "SUPER_ADMIN" || user.role === "ADMIN";
  const canSearchPeople = ["SUPER_ADMIN", "ADMIN", "REVIEWER"].includes(user.role);
  const faceStatus = useQuery({
    queryKey: ["face-search-status"],
    queryFn: facesApi.status,
    enabled: canSearchPeople,
    retry: false,
  });
  const facesEnabled = canSearchPeople && faceStatus.data?.enabled === true;

  const sourceListing = useQuery({
    queryKey: ["all-archive-sources"],
    queryFn: ({ signal }) => archiveApi.browseArchive(new URLSearchParams(), signal),
    retry: false,
  });
  const sources = sourceListing.data?.sources ?? [];
  const firstAvailableSourceId = sources.find((item) => item.available)?.id ?? null;
  const effectiveSourceId = sourceId ?? firstAvailableSourceId;
  const effectiveFolder = !sourceId && effectiveSourceId ? "." : folder;

  useEffect(() => {
    const timer = window.setTimeout(() => { setQuery(text.trim()); setOffset(0); }, 250);
    return () => window.clearTimeout(timer);
  }, [text]);

  const params = useMemo(() => {
    const value = new URLSearchParams({ folder: effectiveFolder, limit: "50", offset: String(offset), sort, direction });
    if (effectiveSourceId) value.set("source_id", effectiveSourceId);
    if (query) value.set("q", query);
    if (mediaType) value.set("media_type", mediaType);
    if (state) value.set("state", state);
    if (extension.trim()) value.set("extension", extension.trim().replace(/^\./, ""));
    if (modifiedAfter != null) value.set("modified_after", String(modifiedAfter));
    if (sizeRange === "small") value.set("max_size", String(1024 * 1024 - 1));
    if (sizeRange === "medium") { value.set("min_size", String(1024 * 1024)); value.set("max_size", String(100 * 1024 * 1024)); }
    if (sizeRange === "large") value.set("min_size", String(100 * 1024 * 1024 + 1));
    return value;
  }, [effectiveSourceId, effectiveFolder, query, mediaType, state, extension, modifiedAfter, sizeRange, sort, direction, offset]);
  const listing = useQuery({
    queryKey: ["all-archive", params.toString()],
    queryFn: ({ signal }) => archiveApi.browseArchive(params, signal),
    enabled: activeTab === "folders" && Boolean(effectiveSourceId),
    retry: false,
  });
  useEffect(() => {
    if (activeTab !== "folders" || sourceId || !sourceListing.isSuccess || !firstAvailableSourceId) return;
    router.replace(`/all-archive?source=${encodeURIComponent(firstAvailableSourceId)}`, { scroll: false });
  }, [activeTab, router, sourceId, sourceListing.isSuccess, firstAvailableSourceId]);
  const data = listing.data;
  const selected = data?.items.find((item) => item.id === selectedId) ?? null;
  const result = selected ? toArchiveResult(selected) : null;
  const metadata = useQuery({ queryKey: ["archive-media", selected?.id], queryFn: () => archiveApi.mediaMetadata(selected!.id), enabled: Boolean(selected), retry: false });
  const imageMetadata = useQuery({
    queryKey: ["archive-image-metadata", selected?.id], queryFn: () => archiveApi.imageMetadata(selected!.id),
    enabled: ["image", "screenshot", "video"].includes(selected?.kind ?? ""), retry: false,
  });
  const activeFilters = [mediaType, state, extension, sizeRange, modifiedAfter != null, query].filter(Boolean).length;
  const maxPages = data ? Math.ceil(data.total / data.limit) : 0;
  const error = listing.error instanceof ArchiveApiError && listing.error.status === 404
    ? "This source or folder is no longer available. Choose a source again."
    : listing.error instanceof Error ? listing.error.message : "Could not read indexed archive items.";
  const setLocation = (nextSource: string | null, nextFolder = ".") => {
    setSourceId(nextSource); setFolder(nextFolder); setOffset(0); setSelectedId(null);
    const params = new URLSearchParams();
    if (nextSource) params.set("source", nextSource);
    if (nextFolder !== ".") params.set("folder", nextFolder);
    router.push(`/all-archive${params.size ? `?${params.toString()}` : ""}`, { scroll: false });
  };
  const navigateFolder = (nextFolder: string) => {
    setSourceId(effectiveSourceId); setFolder(nextFolder); setOffset(0); setSelectedId(null);
    const params = new URLSearchParams();
    if (effectiveSourceId) params.set("source", effectiveSourceId);
    if (nextFolder !== ".") params.set("folder", nextFolder);
    router.push(`/all-archive?${params.toString()}`, { scroll: false });
  };
  const clearFilters = () => {
    setText(""); setQuery(""); setMediaType(""); setState(""); setExtension(""); setSizeRange(""); setModifiedAfter(null); setModifiedRange(""); setOffset(0);
  };
  const selectItem = (item: ArchiveItem) => setSelectedId(item.id);
  const setBrowseTab = (nextTab: BrowseTab) => {
    const nextParams = new URLSearchParams();
    if (nextTab === "folders") {
      if (effectiveSourceId) nextParams.set("source", effectiveSourceId);
      if (effectiveFolder !== ".") nextParams.set("folder", effectiveFolder);
    } else {
      nextParams.set("tab", nextTab);
    }
    const qs = nextParams.toString();
    router.replace(`/all-archive${qs ? `?${qs}` : ""}`, { scroll: false });
  };

  const browseTabs: Array<{ id: BrowseTab; label: string; icon: typeof Archive }> = [
    { id: "folders", label: "Folders", icon: Archive },
    { id: "projects", label: "Projects", icon: FolderKanban },
    { id: "timeline", label: "Timeline", icon: CalendarRange },
    { id: "places", label: "Places", icon: MapPin },
  ];

  return <main className="bg-sand-deep/65 p-2 sm:p-3">
    <section aria-label="IIHS Media Archive browse hub" className="flex h-[calc(100dvh-16px)] w-full flex-col overflow-hidden rounded-xl border border-rule-grey/60 bg-white shadow-[0_12px_40px_rgba(34,34,34,0.09)] sm:h-[calc(100dvh-24px)]">
      <header className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-3 border-b border-rule-grey/45 bg-white px-4 py-2.5 sm:px-6">
        <div className="flex items-center gap-2.5 border-r border-rule-grey/40 pr-4">
          <Image src="/IIHS-logo.svg" alt="IIHS" width={37} height={26} className="h-[24px] w-auto" priority />
          <span className="whitespace-nowrap font-serif text-[15px] font-medium tracking-[-0.015em] text-ink">Media Archive</span>
        </div>
        <div className="flex min-w-0 items-center gap-1 sm:gap-2">
          {canManage ? <Link href="/settings" aria-label="Settings" title="Settings" className="grid size-10 place-items-center rounded-md text-ink/65 transition-colors hover:bg-sand-deep/50 hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"><Settings aria-hidden="true" className="size-[18px]" strokeWidth={1.75} /></Link> : null}
          {canManageUsers ? <Link href="/admin" aria-label="User administration" title="User administration" className="grid size-10 place-items-center rounded-md text-ink/65 transition-colors hover:bg-sand-deep/50 hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"><Users aria-hidden="true" className="size-[18px]" strokeWidth={1.75} /></Link> : null}
          <SessionActions />
        </div>
      </header>
      <ArchiveSectionNav
        active="all-archive"
        canPeople={facesEnabled}
        canReview={facesEnabled}
      />

      <div className="flex shrink-0 flex-wrap items-end justify-between gap-4 border-b border-rule-grey/40 bg-white px-4 pt-3 sm:px-6">
        <div className="pb-2.5">
          <SplitText
            text="Browse the Archive"
            tag="h1"
            effect="rise"
            trigger="load"
            duration={0.5}
            delay={25}
            className="font-serif text-xl font-normal tracking-[-0.02em] text-ink"
          />
        </div>
        <div
          role="tablist"
          aria-label="Browse views"
          className="flex items-center gap-1 overflow-x-auto"
        >
          {browseTabs.map((tab) => {
            const TabIcon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setBrowseTab(tab.id)}
                className={`inline-flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brick ${
                  isActive
                    ? "border-brick text-brick"
                    : "border-transparent text-ink/70 hover:border-rule-grey/70 hover:text-ink"
                }`}
              >
                <TabIcon aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {activeTab === "projects" ? (
        <div key="projects" className="iihs-panel-enter flex min-h-0 flex-1 flex-col overflow-hidden">
          <ProjectsShell user={user} embedded />
        </div>
      ) : activeTab === "timeline" ? (
        <div key="timeline" className="iihs-panel-enter flex min-h-0 flex-1 flex-col overflow-hidden">
          <ExploreShell user={user} embedded initialTab="timeline" />
        </div>
      ) : activeTab === "places" ? (
        <div key="places" className="iihs-panel-enter flex min-h-0 flex-1 flex-col overflow-hidden">
          <ExploreShell user={user} embedded initialTab="places" />
        </div>
      ) : (
      <div key="folders" className="iihs-panel-enter flex min-h-0 flex-1 overflow-hidden">
        <aside aria-label="Archive sources and folders" className="hidden w-56 shrink-0 flex-col overflow-auto border-r border-rule-grey/40 bg-sand-light/55 p-3 md:flex lg:w-64">
          <p className="px-2 pb-2 text-xs font-semibold text-ink/60">Configured sources</p>
          {sources.map((source) => <button key={source.id} type="button" onClick={() => setLocation(source.id)} disabled={!source.available}
            aria-current={source.id === effectiveSourceId && effectiveFolder === "." ? "page" : undefined}
            className={`mb-1 flex min-h-9 items-center gap-2 rounded-md px-2.5 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-brick ${source.id === effectiveSourceId ? "bg-warm-sand font-semibold text-brick" : "text-ink hover:bg-sand-deep/40"} disabled:cursor-not-allowed disabled:opacity-50`}>
            <Archive aria-hidden="true" className="size-4 shrink-0" /><span className="min-w-0 flex-1 truncate">{source.name}</span>
          </button>)}
          {sourceListing.isError ? <p className="px-2 text-xs text-ink/65">Could not load archive sources.</p> : sourceListing.isSuccess && !sources.length ? <p className="px-2 text-xs text-ink/65">No archive sources configured.</p> : null}
          {effectiveSourceId ? <>
            <div className="my-3 border-t border-rule-grey/35" />
            <button type="button" onClick={() => setLocation(effectiveSourceId)} aria-current={effectiveFolder === "." ? "page" : undefined}
              className="flex min-h-9 items-center gap-2 rounded-md px-2.5 text-left text-sm font-medium text-ink transition-colors hover:bg-sand-deep/40 focus-visible:outline-2 focus-visible:outline-brick">
              <Archive aria-hidden="true" className="size-4 text-brick" />All files
            </button>
            {data?.breadcrumbs.slice(1).map((crumb, index) => <button key={crumb.relative_path} type="button"
              onClick={() => navigateFolder(crumb.relative_path)}
              aria-current={crumb.relative_path === effectiveFolder ? "page" : undefined}
              className="flex min-h-9 items-center gap-2 rounded-md px-2 text-left text-sm text-ink transition-colors hover:bg-sand-deep/40 focus-visible:outline-2 focus-visible:outline-brick"
              style={{ paddingLeft: `${12 + (index + 1) * 12}px` }}>
              <span className="size-1.5 rounded-full bg-rule-grey" aria-hidden="true" />{crumb.name}
            </button>)}
          {data?.folders.map((child) => <button key={child.relative_path} type="button"
              onClick={() => navigateFolder(child.relative_path)}
              className="flex min-h-9 items-center gap-2 rounded-md px-2 text-left text-sm text-ink transition-colors hover:bg-sand-deep/40 focus-visible:outline-2 focus-visible:outline-brick"
              style={{ paddingLeft: `${12 + data.breadcrumbs.length * 12}px` }}>
              <span className="size-1.5 rounded-full bg-brick/70" aria-hidden="true" /><span className="min-w-0 flex-1 truncate">{child.name}</span>
              <span className="font-mono text-xs tabular-nums text-ink/55">{child.file_count ?? "—"}</span>
            </button>)}
          </> : null}
          <p className="mt-auto px-2 pt-5 text-xs leading-5 text-ink/55">Files come from configured folders. DigUp indexing is managed separately in Settings.</p>
        </aside>

        <section aria-label="Indexed media" className={`${selected ? "max-xl:hidden" : ""} flex min-w-0 flex-1 flex-col overflow-hidden bg-white`}>
          <div className="shrink-0 border-b border-rule-grey/40 px-4 py-3 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <nav aria-label="Folder breadcrumbs" className="flex min-w-0 items-center gap-1 overflow-x-auto text-sm">
                  {(data?.breadcrumbs ?? []).map((crumb, index) => <span key={crumb.relative_path} className="inline-flex shrink-0 items-center gap-1">
                    {index ? <ChevronRight aria-hidden="true" className="size-3.5 text-ink/40" /> : null}
                    {index === (data?.breadcrumbs.length ?? 0) - 1 ? <span className="font-semibold text-ink">{crumb.name}</span> :
                      <button type="button" className="text-ink/65 transition-colors hover:text-brick focus-visible:outline-2 focus-visible:outline-brick" onClick={() => navigateFolder(crumb.relative_path)}>{crumb.name}</button>}
                  </span>)}
                  {!data?.breadcrumbs.length ? <h1 className="font-serif text-lg font-normal text-ink">All Archive</h1> : null}
                </nav>
                <p className="mt-1 font-mono text-xs tabular-nums text-ink/60">{data ? `${data.total.toLocaleString()} ${data.total === 1 ? "file" : "files"}` : "Browse files in configured source folders"}</p>
              </div>
              <div className="flex items-center gap-2">
                <Button type="button" variant="ghost" size="icon" className="size-9" aria-label="Refresh archive" title="Refresh archive" onClick={() => void (effectiveSourceId ? listing.refetch() : sourceListing.refetch())}><RefreshCw aria-hidden="true" className={`size-4 ${(effectiveSourceId ? listing.isFetching : sourceListing.isFetching) ? "animate-spin" : ""}`} /></Button>
                <div className="flex h-9 items-center rounded-md border border-rule-grey/50 bg-sand-light/40 p-0.5" aria-label="View mode">
                  <button type="button" aria-label="Grid view" aria-pressed={view === "grid"} onClick={() => setView("grid")} className={`grid size-8 place-items-center rounded-sm transition-colors focus-visible:outline-2 focus-visible:outline-brick ${view === "grid" ? "bg-warm-sand text-brick" : "text-ink/65 hover:bg-sand-light"}`}><Grid2X2 aria-hidden="true" className="size-4" /></button>
                  <button type="button" aria-label="List view" aria-pressed={view === "list"} onClick={() => setView("list")} className={`grid size-8 place-items-center rounded-sm transition-colors focus-visible:outline-2 focus-visible:outline-brick ${view === "list" ? "bg-warm-sand text-brick" : "text-ink/65 hover:bg-sand-light"}`}><List aria-hidden="true" className="size-4" /></button>
                </div>
              </div>
            </div>
            <div className="mt-3 grid gap-2 lg:grid-cols-[minmax(180px,1fr)_auto_auto_auto_auto]">
              <label className="flex h-9 min-w-0 items-center gap-2 rounded-md border border-rule-grey/55 bg-sand-light/80 px-3 transition-colors focus-within:border-brick focus-within:bg-white focus-within:ring-2 focus-within:ring-brick/12">
                <Search aria-hidden="true" className="size-4 shrink-0 text-brick" /><input aria-label="Search within this folder" value={text} onChange={(event) => setText(event.target.value)} placeholder="Search within this folder" className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-ink/45" />
              </label>
              <select aria-label="Filter media type" value={mediaType} onChange={(event) => { setMediaType(event.target.value); setOffset(0); }} className="h-9 rounded-md border border-rule-grey/55 bg-white px-2.5 text-sm text-ink transition-colors hover:border-rule-grey focus-visible:outline-2 focus-visible:outline-brick">{typeOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
              <select aria-label="Filter processing state" value={state} onChange={(event) => { setState(event.target.value); setOffset(0); }} className="h-9 rounded-md border border-rule-grey/55 bg-white px-2.5 text-sm text-ink transition-colors hover:border-rule-grey focus-visible:outline-2 focus-visible:outline-brick">{stateOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
              <select aria-label="Filter modified date" value={modifiedRange} onChange={(event) => { const range = event.target.value; setModifiedRange(range); setModifiedAfter(range === "today" ? Math.floor(new Date().setHours(0, 0, 0, 0) / 1000) : range ? Math.floor(Date.now() / 1000) - Number(range) * 86400 : null); setOffset(0); }} className="h-9 rounded-md border border-rule-grey/55 bg-white px-2.5 text-sm text-ink transition-colors hover:border-rule-grey focus-visible:outline-2 focus-visible:outline-brick">
                <option value="">Any modified date</option><option value="today">Today</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option>
              </select>
              <div className="flex gap-2">
                <select aria-label="Filter file size" value={sizeRange} onChange={(event) => { setSizeRange(event.target.value); setOffset(0); }} className="h-9 min-w-0 flex-1 rounded-md border border-rule-grey/55 bg-white px-2.5 text-sm text-ink transition-colors hover:border-rule-grey focus-visible:outline-2 focus-visible:outline-brick"><option value="">Any size</option><option value="small">Under 1 MB</option><option value="medium">1–100 MB</option><option value="large">Over 100 MB</option></select>
                <input aria-label="Filter extension" value={extension} onChange={(event) => { setExtension(event.target.value); setOffset(0); }} placeholder=".ext" className="h-9 w-20 rounded-md border border-rule-grey/55 bg-white px-2.5 font-mono text-sm outline-none transition-colors focus:border-brick focus:ring-2 focus:ring-brick/12" />
              </div>
            </div>
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <label className="text-xs font-medium text-ink/60">Sort</label><select aria-label="Sort archive items" value={`${sort}:${direction}`} onChange={(event) => { const [nextSort, nextDirection] = event.target.value.split(":"); setSort(nextSort); setDirection(nextDirection); setOffset(0); }} className="h-8 rounded-md border border-rule-grey/50 bg-white px-2 text-xs text-ink focus-visible:outline-2 focus-visible:outline-brick"><option value="name:asc">Name A–Z</option><option value="name:desc">Name Z–A</option><option value="modified:desc">Recently modified</option><option value="modified:asc">Oldest modified</option><option value="size:desc">Largest first</option><option value="size:asc">Smallest first</option><option value="state:asc">Processing state</option></select>
              </div>
              {activeFilters ? <button type="button" onClick={clearFilters} className="text-xs font-medium text-brick underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-brick">Clear filters ({activeFilters})</button> : null}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto">
            {effectiveSourceId && listing.isLoading ? <div role="status" className="grid h-full place-items-center text-sm text-ink/60">Loading archive files…</div> : effectiveSourceId && listing.isError ? <div role="alert" className="grid h-full place-items-center px-6 text-center"><div><h2 className="font-serif text-lg font-normal text-ink">Archive listing unavailable</h2><p className="mt-2 max-w-md text-sm text-ink/65">{error}</p><p className="mt-2 text-sm text-ink/65">Choose a configured source from the sidebar to return to its root folder.</p><Button className="mt-4 h-9" variant="outline" onClick={() => void listing.refetch()}>Try again</Button></div></div> : !effectiveSourceId && sourceListing.isLoading ? <div role="status" className="grid h-full place-items-center text-sm text-ink/60">Loading configured sources…</div> : !effectiveSourceId && sourceListing.isError ? <div role="alert" className="grid h-full place-items-center px-6 text-center"><div><h2 className="font-serif text-lg font-normal text-ink">Archive sources unavailable</h2><p className="mt-2 text-sm text-ink/65">{sourceListing.error instanceof Error ? sourceListing.error.message : "Could not read configured sources."}</p><Button className="mt-4 h-9" variant="outline" onClick={() => void sourceListing.refetch()}>Try again</Button></div></div> : !effectiveSourceId ? <div className="grid h-full place-items-center px-6 text-center"><div><Archive aria-hidden="true" className="mx-auto size-9 text-brick/70" /><h2 className="mt-3 font-serif text-lg font-normal text-ink">No archive source available</h2><p className="mt-1 max-w-sm text-sm text-ink/65">Configure an available source folder in Settings to browse its files.</p><div className="mt-4 flex flex-wrap justify-center gap-2 md:hidden">{sources.map((source) => <Button key={source.id} type="button" variant="outline" className="h-9" disabled={!source.available} onClick={() => setLocation(source.id)}>{source.name}</Button>)}</div></div></div> : !data || (!data.items.length && !data.folders.length) ? <div className="grid h-full place-items-center px-6 text-center"><div><Archive aria-hidden="true" className="mx-auto size-8 text-brick/65" /><h2 className="mt-3 font-serif text-lg font-normal text-ink">{data?.total ? "No files on this page" : query || activeFilters ? "No files match these filters" : "No files in this folder"}</h2><p className="mt-1 text-sm text-ink/65">{query || activeFilters ? "Adjust or clear the filters to see more files." : "This available folder contains no supported files."}</p></div></div> : <>
              {data.folders.length ? <div className="border-b border-rule-grey/35 bg-sand-light/30 px-4 py-3 sm:px-6"><p className="mb-2 text-xs font-semibold text-ink/60">Folders</p><div className="flex flex-wrap gap-2">{data.folders.map((child) => <button key={child.relative_path} type="button" onClick={() => navigateFolder(child.relative_path)} className="inline-flex h-9 max-w-full items-center gap-2 rounded-md border border-rule-grey/45 bg-white px-3 text-sm text-ink transition-colors hover:border-brick/40 hover:bg-warm-sand/60 focus-visible:outline-2 focus-visible:outline-brick"><Archive aria-hidden="true" className="size-4 shrink-0 text-brick" /><span className="truncate">{child.name}</span><span className="font-mono text-xs tabular-nums text-ink/55">{child.file_count ?? "—"}</span></button>)}</div></div> : null}
              {view === "grid" ? <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-[repeat(auto-fill,minmax(200px,1fr))] sm:gap-5 sm:p-6">
                {data.items.map((item) => <ArchiveGridCard key={item.id} item={item} selected={item.id === selectedId} onClick={() => selectItem(item)} />)}
              </div> : <div className="min-w-[760px] p-4 sm:p-6"><div className="grid grid-cols-[minmax(220px,2fr)_minmax(120px,1fr)_minmax(160px,1.4fr)_110px_100px_140px] gap-3 border-b border-rule-grey/45 bg-sand-light/55 px-3 py-2.5 text-xs font-semibold text-ink/65"><span>Name</span><span>Type</span><span>Folder</span><span>Index status</span><span>Size</span><span>Modified</span></div>
                {data.items.map((item) => { const Icon = fileIcons[item.kind]; return <button key={item.id} type="button" aria-pressed={item.id === selectedId} onClick={() => selectItem(item)} className={`grid w-full grid-cols-[minmax(220px,2fr)_minmax(120px,1fr)_minmax(160px,1.4fr)_110px_100px_140px] gap-3 border-b border-rule-grey/25 px-3 py-2.5 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-brick ${item.id === selectedId ? "bg-warm-sand/80" : "hover:bg-sand-light/65"}`}><span className="flex min-w-0 items-center gap-2 font-medium text-ink"><Icon aria-hidden="true" className="size-4 shrink-0 text-brick" /><span className="truncate">{item.name}</span></span><span className="capitalize text-ink/70">{item.engine_kind === "pdf" || item.engine_kind === "doc" ? "Document" : item.engine_kind}</span><span className="truncate text-ink/65">{item.folder}</span><span className="text-xs text-ink/70">{indexingStateLabel(item.processing_state)}</span><span className="font-mono text-xs tabular-nums text-ink/70">{formatBytes(item.size)}</span><span className="font-mono text-xs tabular-nums text-ink/70">{new Date(item.modified * 1000).toLocaleDateString()}</span></button>; })}
              </div>}
            </>}
          </div>
          <footer className="flex min-h-9 shrink-0 items-center justify-between gap-3 border-t border-rule-grey/45 bg-sand-light/60 px-4 text-xs text-ink/70 sm:px-6">
            <span className="truncate">{sources.find((source) => source.id === effectiveSourceId)?.location ?? "Configured archive source"}{data?.schema_version ? ` · DigUp index v${data.schema_version} status` : " · Filesystem listing"}</span>
            <div className="flex shrink-0 items-center gap-2"><span className="font-mono tabular-nums text-ink/80">{data?.total ?? 0} items</span><Button type="button" variant="ghost" size="icon" className="size-8" aria-label="Previous page" disabled={offset === 0} onClick={() => { setOffset(Math.max(0, offset - 50)); setSelectedId(null); }}><ChevronLeft aria-hidden="true" className="size-4" /></Button><span className="font-mono tabular-nums">{maxPages ? Math.floor(offset / 50) + 1 : 0} / {maxPages}</span><Button type="button" variant="ghost" size="icon" className="size-8" aria-label="Next page" disabled={!data || offset + data.limit >= data.total} onClick={() => { setOffset(offset + 50); setSelectedId(null); }}><ChevronRight aria-hidden="true" className="size-4" /></Button></div>
          </footer>
        </section>

        {selected && result ? <div className="flex min-h-0 w-full flex-col overflow-auto xl:w-[clamp(360px,28vw,512px)] xl:shrink-0">
          <button type="button" className="min-h-11 border-b border-rule-grey/40 bg-sand-light/70 px-5 text-left text-sm font-medium text-brick transition-colors hover:bg-warm-sand focus-visible:outline-2 focus-visible:outline-brick xl:hidden" onClick={() => setSelectedId(null)}><ChevronLeft aria-hidden="true" className="mr-1 inline size-4" />Back to archive</button>
          <PreviewPane key={result.id} result={result} metadata={metadata.data as MediaMetadata | undefined} metadataLoading={metadata.isLoading} metadataError={metadata.error instanceof Error ? metadata.error.message : null} imageMetadata={imageMetadata.data as ImageMetadata | undefined} imageMetadataLoading={imageMetadata.isLoading} imageMetadataError={imageMetadata.error instanceof Error ? imageMetadata.error.message : null} />
        </div> : null}
      </div>
      )}
    </section>
  </main>;
}

function ArchiveGridCard({ item, selected, onClick }: { item: ArchiveItem; selected: boolean; onClick: () => void }) {
  const Icon = fileIcons[item.kind];
  return <button type="button" aria-pressed={selected} onClick={onClick} className={`iihs-card group min-w-0 rounded-lg border p-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick ${selected ? "border-brick bg-warm-sand/70 ring-1 ring-brick/35" : "border-rule-grey/35 bg-white hover:bg-sand-light/45"}`}>
    <div className="relative aspect-[4/3] overflow-hidden rounded-[5px] border border-rule-grey/25 bg-sand-light/85">
      {item.preview_url ? <Image src={item.preview_url} alt="" fill sizes="(max-width: 640px) 90vw, (max-width: 1280px) 30vw, 240px" unoptimized className="object-cover" /> : <div className="grid h-full place-items-center text-brick/70"><Icon aria-hidden="true" className="size-9" strokeWidth={1.3} /></div>}
      <span className="absolute bottom-2 right-2 rounded bg-ink/75 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-white">{formatBytes(item.size)}</span>
      <span className="absolute left-2 top-2 rounded border border-rule-grey/35 bg-white/95 px-1.5 py-0.5 text-[10px] font-medium text-ink">{indexingStateLabel(item.processing_state)}</span>
    </div>
    <div className="min-w-0 px-0.5 pt-2.5"><p title={item.name} className="truncate text-sm font-semibold leading-5 text-ink">{item.name}</p><p title={item.folder} className="mt-0.5 truncate text-xs leading-4 text-ink/65">{item.folder}</p><p className="mt-1 font-mono text-[11px] tabular-nums text-ink/55">Modified {new Date(item.modified * 1000).toLocaleDateString()}</p></div>
  </button>;
}

function indexingStateLabel(state: ArchiveItem["processing_state"]): string {
  return ({ done: "Indexed", partial: "Partial", pending: "Processing", failed: "Failed",
    skipped: "Skipped", unindexed: "Not indexed", unknown: "Unknown" })[state];
}
