"use client";

import dynamic from "next/dynamic";
import Image from "next/image";
import Link from "next/link";
import { zodResolver } from "@hookform/resolvers/zod";
import { Activity, PanelRight, Search, Settings, Users, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { searchSchema, type SearchValues } from "@/lib/search-schema";
import type { EnginePrewarm, EngineStatus, IndexingStatus, SearchScope } from "@/lib/archive-types";
import type { FaceStatus } from "@/lib/faces-api";
import { useSearchStore } from "@/store/search-store";
import { SessionActions } from "@/components/auth/session-actions";
import { PeopleSearchPicker } from "@/components/archive/people-search-picker";
import { trailingNameToken, trailingPersonMention } from "@/lib/face-search";
import type { ArchiveViewMode } from "@/components/archive/results-grid";

const IndexingHairline = dynamic(
  () => import("@/components/ui/archive-hairline").then((mod) => mod.IndexingHairline),
);

export type ActiveQueryChip = {
  label: string;
  onRemove: () => void;
};

type Props = {
  canManageArchive: boolean;
  canManageUsers: boolean;
  scope: SearchScope;
  onScopeChange: (scope: SearchScope) => void;
  resultLimit: number;
  onResultLimitChange: (limit: number) => void;
  previewOpen: boolean;
  onPreviewToggle: () => void;
  compactDetails: boolean;
  onCompactPreviewToggle: () => void;
  hasSelection: boolean;
  engine: EngineStatus | undefined;
  engineLoading: boolean;
  engineBusy: boolean;
  engineError: string | null;
  prewarmState: EnginePrewarm["encoder"] | undefined;
  onPrewarm: () => void;
  onReloadSearch: () => void;
  indexing: IndexingStatus | undefined;
  indexingLoading: boolean;
  indexingError: string | null;
  onStartIndexing: () => void;
  onStopIndexing: () => void;
  onBackfillChange: (enabled: boolean) => void;
  indexingBusy: boolean;
  facesEnabled: boolean;
  faceStatus?: FaceStatus;
  faceScanBusy?: boolean;
  onStartFaceScan?: () => void;
  onStopFaceScan?: () => void;
  facePeople: Array<{ id: string; display_name: string }>;
  selectedPeople: string[];
  excludedPeople: string[];
  onPeopleChange: (people: string[]) => void;
  onExcludedPeopleChange: (people: string[]) => void;
  viewMode?: ArchiveViewMode;
  onViewModeChange?: (mode: ArchiveViewMode) => void;
  onOpenCommandPalette?: () => void;
  activeChips?: ActiveQueryChip[];
};

export function ArchiveToolbar({ canManageArchive, canManageUsers, scope, onScopeChange, resultLimit, onResultLimitChange, previewOpen, onPreviewToggle, compactDetails, onCompactPreviewToggle, hasSelection, engine, engineLoading, engineBusy, engineError, prewarmState, onPrewarm, onReloadSearch, indexing, indexingLoading, indexingError, onStartIndexing, onStopIndexing, onBackfillChange, indexingBusy, facesEnabled, faceStatus, faceScanBusy, onStartFaceScan, onStopFaceScan, facePeople, selectedPeople, excludedPeople, onPeopleChange, onExcludedPeopleChange, viewMode = "grid", onViewModeChange, onOpenCommandPalette, activeChips }: Props) {
  const query = useSearchStore((state) => state.query);
  const mode = useSearchStore((state) => state.mode);
  const naturalPeople = useSearchStore((state) => state.naturalPeople);
  const setQuery = useSearchStore((state) => state.setQuery);
  const setMode = useSearchStore((state) => state.setMode);
  const setNaturalPeople = useSearchStore((state) => state.setNaturalPeople);
  const composing = useRef(false);
  const [peoplePickerOpen, setPeoplePickerOpen] = useState(false);
  const [peoplePickerFilter, setPeoplePickerFilter] = useState("");
  const [activePeopleIndex, setActivePeopleIndex] = useState(0);
  const [pendingQueryWithoutName, setPendingQueryWithoutName] = useState<string | null>(null);
  const { register, control, setValue, formState: { errors } } = useForm<SearchValues>({
    resolver: zodResolver(searchSchema),
    mode: "onChange",
    defaultValues: { query },
  });
  useEffect(() => setValue("query", query), [query, setValue]);
  const value = useWatch({ control, name: "query" });
  const field = register("query");
  const indexedCounts = indexing?.roots?.reduce((counts, root) => ({
    indexed: counts.indexed + root.indexed,
    pending: counts.pending + root.pending,
    failed: counts.failed + root.failed,
  }), { indexed: 0, pending: 0, failed: 0 });
  const peopleOptions = facesEnabled ? facePeople.filter((person) =>
    person.display_name.toLocaleLowerCase().includes(peoplePickerFilter.toLocaleLowerCase())
    && !selectedPeople.includes(person.id) && !excludedPeople.includes(person.id),
  ).slice(0, 8) : [];
  function addPerson(personId: string) {
    if (!selectedPeople.includes(personId) && !excludedPeople.includes(personId) && selectedPeople.length + excludedPeople.length < 10) {
      onPeopleChange([...selectedPeople, personId]);
    }
    if (pendingQueryWithoutName !== null) {
      setValue("query", pendingQueryWithoutName);
      setQuery(pendingQueryWithoutName);
      setPendingQueryWithoutName(null);
    }
    setPeoplePickerOpen(false);
    setPeoplePickerFilter("");
  }
  function toggleExcludedPerson(personId: string) {
    if (excludedPeople.includes(personId)) {
      onExcludedPeopleChange(excludedPeople.filter((id) => id !== personId));
      onPeopleChange([...selectedPeople, personId]);
    } else {
      onPeopleChange(selectedPeople.filter((id) => id !== personId));
      onExcludedPeopleChange([...excludedPeople, personId]);
    }
  }
  function removePerson(personId: string) {
    onPeopleChange(selectedPeople.filter((id) => id !== personId));
    onExcludedPeopleChange(excludedPeople.filter((id) => id !== personId));
  }
  function updateQuery(nextValue: string) {
    const mention = facesEnabled ? trailingPersonMention(nextValue) : null;
    if (mention) {
      setValue("query", mention.query);
      setQuery(mention.query);
      setPeoplePickerFilter(mention.filter);
      setPendingQueryWithoutName(null);
      setActivePeopleIndex(0);
      setPeoplePickerOpen(true);
      return;
    }
    setQuery(nextValue);
    const nameToken = facesEnabled ? trailingNameToken(nextValue) : null;
    if (nameToken) {
      const needle = nameToken.token.toLocaleLowerCase();
      const hasMatch = facePeople.some((person) =>
        !selectedPeople.includes(person.id)
        && !excludedPeople.includes(person.id)
        && person.display_name.toLocaleLowerCase().split(/\s+/).some((part) => part.startsWith(needle)),
      );
      if (hasMatch) {
        setPeoplePickerFilter(nameToken.token);
        setPendingQueryWithoutName(nameToken.query);
        setActivePeopleIndex(0);
        setPeoplePickerOpen(true);
        return;
      }
    }
    setPendingQueryWithoutName(null);
    setPeoplePickerOpen(false);
  }

  return (
    <div className="shrink-0 border-b border-rule-grey/45 bg-white">
      <div className="flex min-h-16 flex-wrap items-center gap-2 px-4 py-2.5 sm:gap-2.5 sm:px-6">
        <div className="flex shrink-0 items-center gap-2.5 border-r border-rule-grey/40 pr-3 sm:pr-4">
          <Image src="/IIHS-logo.svg" alt="IIHS" width={37} height={26} className="h-[24px] w-auto" priority />
          <span className="hidden whitespace-nowrap font-serif text-[15px] font-medium tracking-[-0.015em] text-ink sm:inline">Media Archive</span>
        </div>
        <label className="order-last flex h-10 min-w-0 basis-full items-center gap-2.5 rounded-md border border-rule-grey/55 bg-sand-light/80 px-3 text-ink transition-colors focus-within:border-brick focus-within:bg-white focus-within:ring-2 focus-within:ring-brick/12 sm:order-none sm:flex-1 sm:basis-auto">
          <Search aria-hidden="true" className="size-4 shrink-0 text-brick" strokeWidth={1.8} />
          <input
            {...field}
            ref={(element) => field.ref(element)}
            aria-label="Search the archive"
            aria-invalid={Boolean(errors.query)}
            aria-describedby={errors.query ? "search-error" : undefined}
            placeholder={facesEnabled ? "Search photos, videos, documents, or type a person's name…" : "Search photos, videos, or documents…"}
            onChange={(event) => {
              void field.onChange(event);
              if (!composing.current && !("isComposing" in event.nativeEvent && event.nativeEvent.isComposing === true)) {
                updateQuery(event.target.value);
              }
            }}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={(event) => { composing.current = false; updateQuery(event.currentTarget.value); }}
            onKeyDown={(event) => {
              if (peoplePickerOpen && !event.nativeEvent.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
                if (event.key === "ArrowDown" && peopleOptions.length) {
                  event.preventDefault();
                  setActivePeopleIndex((index) => (index + 1) % peopleOptions.length);
                  return;
                }
                if (event.key === "ArrowUp" && peopleOptions.length) {
                  event.preventDefault();
                  setActivePeopleIndex((index) => (index + peopleOptions.length - 1) % peopleOptions.length);
                  return;
                }
                if (event.key === "Enter" && peopleOptions[activePeopleIndex]) {
                  event.preventDefault();
                  const nextQuery = pendingQueryWithoutName ?? value ?? "";
                  addPerson(peopleOptions[activePeopleIndex].id);
                  setValue("query", nextQuery);
                  return;
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  setPeoplePickerOpen(false);
                  return;
                }
              }
              if (event.key === "Escape" && !event.nativeEvent.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && query) {
                event.preventDefault();
                setValue("query", "");
                setQuery("");
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink/45"
          />
          {value ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setValue("query", "");
                setQuery("");
              }}
              className="grid size-7 shrink-0 place-items-center rounded-md text-ink/50 transition-colors hover:bg-sand-deep/55 hover:text-ink focus-visible:outline-2 focus-visible:outline-brick"
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          ) : null}
          {facesEnabled && facePeople.length > 0 ? (
            <>
              <span className="h-5 border-l border-rule-grey/45" aria-hidden="true" />
              <button
                type="button"
                aria-label="Browse enrolled people"
                aria-expanded={peoplePickerOpen}
                onClick={() => {
                  setPeoplePickerFilter("");
                  setPendingQueryWithoutName(null);
                  setActivePeopleIndex(0);
                  setPeoplePickerOpen((open) => !open);
                }}
                className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brick ${peoplePickerOpen || selectedPeople.length > 0 ? "bg-warm-sand text-brick" : "text-ink/70 hover:bg-sand-deep/50 hover:text-ink"}`}
              >
                <Users aria-hidden="true" className="size-3.5" />
                <span>People</span>
                {selectedPeople.length > 0 ? (
                  <span className="rounded bg-brick px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-white">{selectedPeople.length}</span>
                ) : null}
              </button>
            </>
          ) : null}
          <span className="h-5 border-l border-rule-grey/45" aria-hidden="true" />
          <select
            aria-label="Search mode"
            value={facesEnabled && naturalPeople && mode === "hybrid" ? "hybrid_people" : mode}
            onChange={(event) => {
              const next = event.target.value;
              if (next === "hybrid_people") {
                setMode("hybrid");
                setNaturalPeople?.(true);
              } else {
                setMode(next as "keyword" | "hybrid");
                setNaturalPeople?.(false);
              }
            }}
            className="shrink-0 bg-transparent text-xs font-medium text-ink/80 focus-visible:outline-2 focus-visible:outline-brick sm:text-sm"
          >
            <option value="hybrid">Hybrid</option>
            <option value="keyword">Keyword</option>
            {facesEnabled ? <option value="hybrid_people">Hybrid + People</option> : null}
          </select>
        </label>
        <PeopleSearchPicker enabled={facesEnabled} people={facePeople} query={query}
          included={selectedPeople} excluded={excludedPeople} open={peoplePickerOpen}
          filter={peoplePickerFilter} activeIndex={activePeopleIndex}
          onAdd={addPerson} onExclude={toggleExcludedPerson} onRemove={removePerson}
          onSelectIndex={setActivePeopleIndex} onClose={() => setPeoplePickerOpen(false)}
          onQueryChange={(nextQuery) => { setValue("query", nextQuery); setQuery(nextQuery); }} />
        {onOpenCommandPalette ? (
          <button
            type="button"
            aria-label="Open command palette"
            title="Open command palette (⌘K)"
            onClick={onOpenCommandPalette}
            className="hidden h-10 shrink-0 items-center gap-1 rounded-md border border-rule-grey/55 bg-sand-light/75 px-2.5 font-mono text-[11px] font-medium text-ink/70 transition-colors hover:border-brick/45 hover:bg-warm-sand hover:text-ink focus-visible:outline-2 focus-visible:outline-brick md:inline-flex"
          >
            <kbd className="font-mono">⌘K</kbd>
          </button>
        ) : null}
        {onViewModeChange ? (
          <div
            role="group"
            aria-label="View mode"
            className="inline-flex h-10 shrink-0 items-center rounded-md border border-rule-grey/55 bg-sand-light/70 p-0.5"
          >
            {([
              { id: "grid", label: "Contact Sheet" },
              { id: "masonry", label: "Masonry" },
              { id: "ledger", label: "Ledger" },
            ] as const).map(({ id, label }) => {
              const active = viewMode === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-label={label}
                  aria-pressed={active}
                  title={label}
                  onClick={() => onViewModeChange(id)}
                  className={`grid size-8 place-items-center rounded transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
                    active
                      ? "bg-white text-brick shadow-[0_1px_2px_rgba(34,34,34,0.08)]"
                      : "text-ink/60 hover:text-ink"
                  }`}
                >
                  {id === "grid" ? (
                    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <rect x="2" y="2" width="5" height="5" rx="0.75" />
                      <rect x="9" y="2" width="5" height="5" rx="0.75" />
                      <rect x="2" y="9" width="5" height="5" rx="0.75" />
                      <rect x="9" y="9" width="5" height="5" rx="0.75" />
                    </svg>
                  ) : id === "masonry" ? (
                    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <rect x="2" y="2" width="5" height="7" rx="0.75" />
                      <rect x="9" y="2" width="5" height="4" rx="0.75" />
                      <rect x="2" y="11" width="5" height="3" rx="0.75" />
                      <rect x="9" y="8" width="5" height="6" rx="0.75" />
                    </svg>
                  ) : (
                    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <line x1="2" y1="4" x2="14" y2="4" />
                      <line x1="2" y1="8" x2="14" y2="8" />
                      <line x1="2" y1="12" x2="14" y2="12" />
                    </svg>
                  )}
                </button>
              );
            })}
          </div>
        ) : null}
        {canManageArchive ? <select aria-label="Search scope" value={scope}
          onChange={(event) => onScopeChange(event.target.value as SearchScope)}
          className="h-10 rounded-md border border-rule-grey/55 bg-white px-2.5 text-sm text-ink/85 transition-colors hover:border-rule-grey focus-visible:outline-2 focus-visible:outline-brick">
          <option value="archive">Archive</option>
          <option value="code">Code</option>
        </select> : null}
        <select aria-label="Maximum search results" value={resultLimit}
          onChange={(event) => onResultLimitChange(Number(event.target.value))}
          className="h-10 rounded-md border border-rule-grey/55 bg-white px-2.5 text-sm text-ink/85 transition-colors hover:border-rule-grey focus-visible:outline-2 focus-visible:outline-brick">
          <option value={20}>20 results</option>
          <option value={50}>50 results</option>
          <option value={100}>100 results</option>
        </select>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={previewOpen ? "Hide preview" : "Show preview"}
          aria-pressed={previewOpen}
          onClick={onPreviewToggle}
          className={`hidden xl:inline-flex ${previewOpen ? "bg-warm-sand/70 text-brick" : "text-ink/65"}`}
        >
          <PanelRight aria-hidden="true" className="size-[18px]" strokeWidth={1.75} />
        </Button>
        <Button type="button" variant="ghost" size="icon" disabled={!hasSelection}
          aria-label={compactDetails ? "Show results" : "Show preview"} aria-pressed={compactDetails}
          onClick={onCompactPreviewToggle} className={`xl:hidden ${compactDetails ? "bg-warm-sand/70 text-brick" : "text-ink/65"}`}>
          <PanelRight aria-hidden="true" className="size-[18px]" strokeWidth={1.75} />
        </Button>
        {canManageArchive ? <details className="relative shrink-0">
          <summary aria-label="Engine and indexing controls" className="grid size-10 cursor-pointer list-none place-items-center rounded-md text-ink/65 transition-colors hover:bg-sand-deep/50 hover:text-ink focus-visible:outline-2 focus-visible:outline-brick [&::-webkit-details-marker]:hidden">
            <Activity aria-hidden="true" className="size-[18px]" strokeWidth={1.75} />
          </summary>
          <section role="region" aria-label="Engine and indexing" className="fixed left-4 right-4 top-16 z-20 max-h-[calc(100dvh-5rem)] overflow-auto rounded-lg border border-rule-grey/60 bg-white p-4 shadow-[0_14px_40px_rgba(34,34,34,0.16)] sm:absolute sm:left-auto sm:right-0 sm:top-12 sm:w-[min(368px,calc(100vw-32px))]">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-ink">Archive engine</h2>
                <p className="mt-1 font-mono text-xs tabular-nums text-ink/65">{engineLoading ? "Checking DigUp…" : engine ? `${engine.files} files · ${engine.vectors} vectors · ${engine.encoder}` : "Backend status unavailable"}</p>
              </div>
              <span className={`mt-1 size-2 shrink-0 rounded-full ${engine ? "bg-emerald-700" : "bg-rule-grey"}`} aria-label={engine ? "Connected" : "Disconnected"} />
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="small" className="h-9" disabled={engineBusy || !engine} onClick={onPrewarm}>Prewarm search</Button>
              <Button type="button" variant="outline" size="small" className="h-9" disabled={engineBusy || !engine || ["starting", "scanning", "indexing", "waiting", "stopping"].includes(indexing?.state ?? "")} onClick={onReloadSearch}>Reload search</Button>
            </div>
            {prewarmState ? <p role="status" className="mt-2 font-mono text-xs text-ink/65">Encoder: {prewarmState}</p> : null}
            {engineError ? <p role="alert" className="mt-2 text-xs text-brick">{engineError}</p> : null}
            <div className="mt-4 border-t border-rule-grey/35 pt-3.5">
              {["starting", "scanning", "indexing", "waiting"].includes(indexing?.state ?? "") ? (
                <div className="mb-3 flex items-center gap-3 rounded-md border border-rule-grey/35 bg-sand-light/65 px-3 py-2">
                  <IndexingHairline surface="sand" className="shrink-0" />
                  <p className="text-xs leading-5 text-ink/75">Scanning configured sources and updating the archive index.</p>
                </div>
              ) : null}
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold capitalize text-ink">{indexingLoading ? "Checking indexing…" : indexing?.state ?? "Index status unavailable"}</p>
                  {indexedCounts ? <p className="mt-1 font-mono text-xs tabular-nums text-ink/65">{indexedCounts.indexed} indexed · {indexedCounts.pending} pending · {indexedCounts.failed} failed{indexing?.total ? ` · ${indexing.done ?? 0}/${indexing.total} processed` : ""}</p> : null}
                </div>
                {indexing?.state === "starting" || indexing?.state === "scanning" || indexing?.state === "indexing" || indexing?.state === "waiting" || indexing?.state === "stopping" ? (
                  <Button type="button" variant="outline" size="small" className="h-9" disabled={indexingBusy || indexing?.state === "stopping"} onClick={onStopIndexing}>Stop</Button>
                ) : (
                  <Button type="button" size="small" className="h-9" disabled={indexingBusy || !engine || indexing?.sync_available !== true} onClick={onStartIndexing}>Index sources</Button>
                )}
              </div>
              {indexing && ["starting", "scanning", "indexing", "waiting"].includes(indexing.state) && typeof indexing.backfill_requested === "boolean" ? <div className="mt-2.5">
                <Button type="button" variant="outline" size="small" className="h-9" disabled={indexingBusy || indexing.state === "starting"}
                  onClick={() => onBackfillChange(!indexing.backfill_requested)}>
                  {indexing.backfill_requested ? "Pause backfill" : "Resume backfill"}
                </Button>
                <p className="mt-1.5 text-xs text-ink/60">{indexing.backfill_requested ? "Backfill requested." : "Backfill pause requested."} Newly found files may still be processed.</p>
              </div> : null}
              {indexingError ? <p role="alert" className="mt-2 text-xs text-brick">{indexingError}</p> : null}
              {indexing?.error ? <p role="alert" className="mt-2 text-xs text-brick">{indexing.error}</p> : null}
              {indexing?.files?.length ? <ul aria-label="Recent indexing events" className="mt-3 max-h-36 space-y-1.5 overflow-auto border-t border-rule-grey/35 pt-2.5 font-mono text-[11px] text-ink/65">{indexing.files.slice(-6).reverse().map((file, index) => <li key={`${file.name}-${index}`} className="flex justify-between gap-2"><span className="truncate">{file.name}</span><span className="shrink-0 text-ink/50">{file.state ?? file.kind ?? "processed"}</span></li>)}</ul> : null}
              <p className="mt-3 text-xs leading-5 text-ink/65">{indexing?.sync_unavailable_reason ?? "Indexing availability could not be verified. Browser file uploads are not available."}</p>
            </div>
            {facesEnabled && faceStatus ? <div className="mt-4 border-t border-rule-grey/35 pt-3.5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-xs font-semibold text-ink">People recognition</h3>
                  <p className="mt-1 font-mono text-xs tabular-nums text-ink/65">
                    {faceStatus.counts.people} enrolled · {faceStatus.counts.detections} matches · {faceStatus.counts.pending_review} to review
                  </p>
                  {faceStatus.enrollment && ["queued", "running"].includes(faceStatus.enrollment.state) ? (
                    <p className="mt-1 font-mono text-xs tabular-nums text-brick">
                      Enrolling: {faceStatus.enrollment.done}/{faceStatus.enrollment.total || "?"}
                    </p>
                  ) : null}
                  <p className="mt-1 font-mono text-xs capitalize tabular-nums text-ink/60">
                    Scan: {faceStatus.scan.state}{faceStatus.scan.total ? ` (${faceStatus.scan.done}/${faceStatus.scan.total})` : ""}
                  </p>
                  {faceStatus.scan.message ? (
                    <p role="alert" className="mt-1 text-xs text-brick">{faceStatus.scan.message}</p>
                  ) : null}
                </div>
                {["queued", "scanning", "paused"].includes(faceStatus.scan.state) ? (
                  <Button type="button" variant="outline" size="small" className="h-9" disabled={faceScanBusy} onClick={onStopFaceScan}>Stop scan</Button>
                ) : (
                  <Button type="button" size="small" className="h-9" disabled={faceScanBusy || faceStatus.counts.people === 0} onClick={onStartFaceScan}>Scan media</Button>
                )}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Link href="/settings" className="inline-flex h-8 items-center rounded-md border border-rule-grey/55 bg-white px-2.5 text-xs font-medium text-ink transition-colors hover:bg-sand-light focus-visible:outline-2 focus-visible:outline-brick">
                  Manage people
                </Link>
                <Link href="/people/review" className="inline-flex h-8 items-center rounded-md border border-rule-grey/55 bg-white px-2.5 text-xs font-medium text-ink transition-colors hover:bg-sand-light focus-visible:outline-2 focus-visible:outline-brick">
                  Review queue{faceStatus.counts.pending_review > 0 ? ` (${faceStatus.counts.pending_review})` : ""}
                </Link>
              </div>
            </div> : null}
          </section>
        </details> : null}
        {canManageArchive ? <Link href="/settings" aria-label="Settings" className="grid size-10 shrink-0 place-items-center rounded-md text-ink/65 transition-colors hover:bg-sand-deep/50 hover:text-brick focus-visible:outline-2 focus-visible:outline-brick">
          <Settings aria-hidden="true" className="size-[18px]" strokeWidth={1.75} />
        </Link> : null}
        {canManageUsers ? <Link href="/admin" aria-label="Administration" className="grid size-10 shrink-0 place-items-center rounded-md text-ink/65 transition-colors hover:bg-sand-deep/50 hover:text-brick focus-visible:outline-2 focus-visible:outline-brick">
          <Users aria-hidden="true" className="size-[18px]" strokeWidth={1.75} />
        </Link> : null}
        <SessionActions />
      </div>
      {activeChips?.length ? (
        <div
          aria-label="Active search filters"
          className="flex flex-wrap items-center gap-1.5 border-t border-rule-grey/30 bg-sand-light/55 px-4 py-1.5 sm:px-6"
        >
          {activeChips.map((chip) => (
            <span
              key={chip.label}
              className="inline-flex items-center gap-1 rounded border border-rule-grey/45 bg-white px-2 py-0.5 text-xs text-ink"
            >
              <span>{chip.label}</span>
              <button
                type="button"
                aria-label={`Remove filter: ${chip.label}`}
                onClick={chip.onRemove}
                className="grid size-4 place-items-center rounded text-ink/55 transition-colors hover:bg-warm-sand hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
              >
                <X aria-hidden="true" className="size-3" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      {errors.query ? <p id="search-error" role="alert" className="px-4 pb-2.5 text-xs text-brick sm:px-6">{errors.query.message}</p> : null}
      <p className="sr-only" aria-live="polite">Search updates against the configured DigUp archive.</p>
    </div>
  );
}
