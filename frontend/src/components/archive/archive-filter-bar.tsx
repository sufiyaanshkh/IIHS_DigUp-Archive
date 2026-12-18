"use client";

import dynamic from "next/dynamic";
import { ChevronDown, FolderKanban, Layers, Search, SlidersHorizontal, Users, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { resultKinds, type ResultFilter } from "@/lib/archive-types";
import type { CatalogProjectSummary, SavedFilter } from "@/lib/catalog-api";

const SavedFiltersBar = dynamic(
  () => import("@/components/archive/saved-filters-bar").then((mod) => mod.SavedFiltersBar),
);

export type PeopleFacet = {
  id: string;
  name: string;
  count: number;
};

export type ArchiveFilterBarProps = {
  activeKind: ResultFilter;
  counts: Record<ResultFilter, number>;
  limit: number;
  onKindChange: (filter: ResultFilter) => void;
  projects?: CatalogProjectSummary[];
  projectSlug: string;
  onProjectChange: (slug: string) => void;
  facesEnabled?: boolean;
  peopleFacets?: PeopleFacet[];
  includedPeople?: string[];
  excludedPeople?: string[];
  peopleMode?: "all" | "any";
  onTogglePerson?: (personId: string) => void;
  onExcludePerson?: (personId: string) => void;
  onPeopleModeChange?: (mode: "all" | "any") => void;
  onClearPeople?: () => void;
  stackRelated: boolean;
  onStackRelatedChange: (next: boolean) => void;
  savedFilters?: SavedFilter[];
  savedFiltersAvailable?: boolean;
  savingFilter?: boolean;
  deletingFilterId?: number | null;
  savedFilterError?: string | null;
  onApplySavedFilter?: (preset: SavedFilter) => void;
  onSaveFilter?: (name: string) => void;
  onDeleteSavedFilter?: (id: number) => void;
};

export function ArchiveFilterBar({
  activeKind,
  counts,
  limit,
  onKindChange,
  projects = [],
  projectSlug,
  onProjectChange,
  facesEnabled = false,
  peopleFacets = [],
  includedPeople = [],
  excludedPeople = [],
  peopleMode = "all",
  onTogglePerson,
  onExcludePerson,
  onPeopleModeChange,
  onClearPeople,
  stackRelated,
  onStackRelatedChange,
  savedFilters = [],
  savedFiltersAvailable = true,
  savingFilter = false,
  deletingFilterId = null,
  savedFilterError = null,
  onApplySavedFilter,
  onSaveFilter,
  onDeleteSavedFilter,
}: ArchiveFilterBarProps) {
  const [openPopover, setOpenPopover] = useState<"people" | "views" | null>(null);
  const [peopleSearch, setPeopleSearch] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openPopover) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpenPopover(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenPopover(null);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [openPopover]);

  const activePeopleCount = includedPeople.length + excludedPeople.length;
  const facetById = useMemo(
    () => new Map(peopleFacets.map((facet) => [facet.id, facet])),
    [peopleFacets],
  );
  const filteredPeople = useMemo(() => {
    const needle = peopleSearch.trim().toLocaleLowerCase();
    const seen = new Set(peopleFacets.map((facet) => facet.id));
    const extras = [...includedPeople, ...excludedPeople]
      .filter((id) => !seen.has(id))
      .map((id) => ({ id, name: "Selected person", count: 0 }));
    const combined = [...peopleFacets, ...extras];
    const includedSet = new Set(includedPeople);
    const excludedSet = new Set(excludedPeople);
    const sorted = combined.sort((a, b) => {
      const rank = (id: string) => (includedSet.has(id) ? 0 : excludedSet.has(id) ? 1 : 2);
      const diff = rank(a.id) - rank(b.id);
      if (diff !== 0) return diff;
      if (b.count !== a.count) return b.count - a.count;
      return a.name.localeCompare(b.name);
    });
    if (!needle) return sorted;
    return sorted.filter((facet) => facet.name.toLocaleLowerCase().includes(needle));
  }, [excludedPeople, includedPeople, peopleFacets, peopleSearch]);

  const showPeopleControl = facesEnabled && (peopleFacets.length > 0 || activePeopleCount > 0);
  const activeViewBadge = (stackRelated ? 1 : 0) + (savedFilters.length > 0 ? 0 : 0);

  return (
    <div
      ref={containerRef}
      role="region"
      aria-label="Archive search filters"
      className="relative flex shrink-0 flex-wrap items-center gap-2 border-b border-rule-grey/40 bg-white px-4 py-1.5 sm:px-6"
    >
      {/* Kind pills */}
      <nav
        aria-label="Filter results by file kind"
        title={`Counts show strong matches among up to ${limit} unfiltered results.`}
        className="flex items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {resultKinds.map(({ id, label }) => {
          const selected = activeKind === id;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={selected}
              onClick={() => onKindChange(selected && id !== "all" ? "all" : id)}
              className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
                selected
                  ? "border-brick bg-brick text-white"
                  : "border-transparent bg-transparent text-ink/75 hover:border-rule-grey/45 hover:bg-sand-light/80 hover:text-ink"
              }`}
            >
              <span>{label}</span>
              {id !== "all" && counts[id] > 0 ? (
                <span
                  className={`font-mono text-[11px] tabular-nums ${
                    selected ? "text-white/85" : "text-ink/50"
                  }`}
                >
                  {counts[id]}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      <div className="ml-auto flex flex-wrap items-center gap-2">
        {/* Project selector dropdown */}
        {projects.length > 0 ? (
          <label className="inline-flex h-8 items-center gap-1.5 rounded-md border border-rule-grey/50 bg-sand-light/60 px-2 text-xs text-ink transition-colors focus-within:border-brick focus-within:bg-white">
            <FolderKanban aria-hidden="true" className="size-3.5 shrink-0 text-brick/80" strokeWidth={1.75} />
            <span className="sr-only">Filter by project</span>
            <select
              aria-label="Filter by project"
              value={projectSlug}
              onChange={(event) => onProjectChange(event.target.value)}
              className="max-w-[180px] bg-transparent pr-1 text-xs font-medium text-ink outline-none"
            >
              <option value="">All projects</option>
              {projects.map((project) => (
                <option key={project.slug} value={project.slug}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        {/* Compact People trigger + active pills */}
        {showPeopleControl ? (
          <div className="flex items-center gap-1">
            {includedPeople.slice(0, 2).map((personId) => {
              const name = facetById.get(personId)?.name ?? personId;
              return (
                <span
                  key={`inc-${personId}`}
                  className="hidden items-center gap-1 rounded border border-brick/40 bg-warm-sand px-2 py-1 text-xs font-medium text-brick md:inline-flex"
                >
                  <span className="max-w-[100px] truncate">{name}</span>
                  {onTogglePerson ? (
                    <button
                      type="button"
                      aria-label={`Remove ${name}`}
                      onClick={() => onTogglePerson(personId)}
                      className="text-brick/75 hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
                    >
                      <X aria-hidden="true" className="size-3" />
                    </button>
                  ) : null}
                </span>
              );
            })}
            <button
              type="button"
              aria-expanded={openPopover === "people"}
              aria-haspopup="dialog"
              onClick={() => setOpenPopover((cur) => (cur === "people" ? null : "people"))}
              className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
                openPopover === "people" || activePeopleCount > 0
                  ? "border-brick/50 bg-warm-sand text-brick"
                  : "border-rule-grey/50 bg-white text-ink/80 hover:border-brick/40 hover:bg-sand-light"
              }`}
            >
              <Users aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
              <span>People</span>
              {activePeopleCount > 0 ? (
                <span className="rounded bg-brick px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums leading-none text-white">
                  {activePeopleCount}
                </span>
              ) : null}
              <ChevronDown
                aria-hidden="true"
                className={`size-3.5 text-ink/55 ${openPopover === "people" ? "rotate-180" : ""}`}
                strokeWidth={1.75}
              />
            </button>
          </div>
        ) : null}

        {/* Filters & Views popover button */}
        <button
          type="button"
          aria-expanded={openPopover === "views"}
          aria-haspopup="dialog"
          onClick={() => setOpenPopover((cur) => (cur === "views" ? null : "views"))}
          className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
            openPopover === "views" || stackRelated
              ? "border-brick/50 bg-warm-sand text-brick"
              : "border-rule-grey/50 bg-white text-ink/80 hover:border-brick/40 hover:bg-sand-light"
          }`}
        >
          <SlidersHorizontal aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
          <span>Filters &amp; Views</span>
          {activeViewBadge > 0 ? (
            <span className="rounded bg-brick px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums leading-none text-white">
              {activeViewBadge}
            </span>
          ) : null}
          <ChevronDown
            aria-hidden="true"
            className={`size-3.5 text-ink/55 ${openPopover === "views" ? "rotate-180" : ""}`}
            strokeWidth={1.75}
          />
        </button>
      </div>

      {/* People Popover */}
      {openPopover === "people" && showPeopleControl ? (
        <div
          role="dialog"
          aria-label="Filter people"
          className="absolute right-4 top-full z-30 mt-1.5 w-[min(340px,calc(100vw-32px))] overflow-hidden rounded-xl border border-rule-grey/55 bg-white shadow-[0_12px_32px_rgba(34,34,34,0.09)] sm:right-6"
        >
          <div className="flex items-center gap-2 border-b border-rule-grey/35 bg-sand-light/60 px-3 py-2">
            <span className="text-xs font-semibold text-ink">People match</span>
            {onPeopleModeChange ? (
              <div
                className="ml-auto flex h-6 items-center rounded border border-rule-grey/45 bg-white p-0.5"
                role="group"
                aria-label="People match mode"
              >
                {(["all", "any"] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={peopleMode === value}
                    onClick={() => onPeopleModeChange(value)}
                    className={`h-full rounded-sm px-2 text-[11px] font-medium transition-colors ${
                      peopleMode === value ? "bg-warm-sand text-brick" : "text-ink/60 hover:text-ink"
                    }`}
                  >
                    {value === "all" ? "All" : "Any"}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <div className="border-b border-rule-grey/30 p-2.5">
            <label className="flex h-8 items-center gap-2 rounded-md border border-rule-grey/45 bg-sand-light/60 px-2.5 focus-within:border-brick focus-within:bg-white">
              <Search aria-hidden="true" className="size-3.5 shrink-0 text-ink/50" />
              <input
                type="text"
                value={peopleSearch}
                onChange={(event) => setPeopleSearch(event.target.value)}
                placeholder="Filter people by name…"
                aria-label="Filter people by name"
                className="min-w-0 flex-1 bg-transparent text-xs text-ink outline-none placeholder:text-ink/45"
              />
              {peopleSearch ? (
                <button
                  type="button"
                  aria-label="Clear people search"
                  onClick={() => setPeopleSearch("")}
                  className="text-ink/50 hover:text-ink"
                >
                  <X aria-hidden="true" className="size-3" />
                </button>
              ) : null}
            </label>
          </div>
          <div className="max-h-64 overflow-y-auto p-1.5">
            {filteredPeople.length > 0 ? (
              <ul className="divide-y divide-rule-grey/15" aria-label="People facets">
                {filteredPeople.map((facet) => {
                  const isIncluded = includedPeople.includes(facet.id);
                  const isExcluded = excludedPeople.includes(facet.id);
                  return (
                    <li key={facet.id} className="flex items-center justify-between gap-2 py-0.5">
                      <button
                        type="button"
                        aria-pressed={isIncluded}
                        onClick={() => onTogglePerson?.(facet.id)}
                        className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs transition-colors ${
                          isIncluded
                            ? "bg-warm-sand font-semibold text-brick"
                            : isExcluded
                              ? "bg-brick/[0.05] text-ink/60 line-through"
                              : "text-ink/85 hover:bg-sand-light/70"
                        }`}
                      >
                        <span className="truncate">{facet.name}</span>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink/50">
                          {facet.count}
                        </span>
                      </button>
                      {onExcludePerson ? (
                        <button
                          type="button"
                          aria-label={`${isExcluded ? "Include" : "Exclude"} ${facet.name}`}
                          onClick={() => onExcludePerson(facet.id)}
                          className={`shrink-0 rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
                            isExcluded
                              ? "border-brick/40 bg-brick/[0.06] text-brick"
                              : "border-transparent text-ink/50 hover:border-rule-grey/40 hover:text-brick"
                          }`}
                        >
                          {isExcluded ? "Include" : "Not"}
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="px-3 py-4 text-center text-xs text-ink/55">No matching people.</p>
            )}
          </div>
          {activePeopleCount > 0 && onClearPeople ? (
            <div className="flex justify-end border-t border-rule-grey/30 bg-sand-light/45 px-3 py-2">
              <button
                type="button"
                onClick={onClearPeople}
                className="text-xs font-medium text-brick underline-offset-2 hover:underline"
              >
                Clear people
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Filters & Views Popover */}
      {openPopover === "views" ? (
        <div
          role="dialog"
          aria-label="Filters and saved views"
          className="absolute right-4 top-full z-30 mt-1.5 w-[min(420px,calc(100vw-32px))] overflow-hidden rounded-xl border border-rule-grey/55 bg-white shadow-[0_12px_32px_rgba(34,34,34,0.09)] sm:right-6"
        >
          <div className="flex items-center justify-between gap-3 border-b border-rule-grey/35 bg-sand-light/55 px-4 py-2.5">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-ink">Display options</p>
              <p className="text-[11px] text-ink/60">Group RAW, JPEG, and sidecar files together</p>
            </div>
            <button
              type="button"
              aria-pressed={stackRelated}
              onClick={() => onStackRelatedChange(!stackRelated)}
              className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
                stackRelated
                  ? "border-brick bg-brick text-white"
                  : "border-rule-grey/55 bg-white text-ink/80 hover:border-brick/45 hover:bg-warm-sand"
              }`}
            >
              <Layers aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
              <span>Stack RAW+JPG</span>
            </button>
          </div>
          {savedFiltersAvailable && onApplySavedFilter && onSaveFilter && onDeleteSavedFilter ? (
            <SavedFiltersBar
              filters={savedFilters}
              saving={savingFilter}
              deletingId={deletingFilterId}
              error={savedFilterError}
              onApply={(preset) => {
                onApplySavedFilter(preset);
                setOpenPopover(null);
              }}
              onSave={onSaveFilter}
              onDelete={onDeleteSavedFilter}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
