"use client";

import Image from "next/image";
import { ChevronDown, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

type Facet = { id: string; name: string; count: number };

function personInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

type Props = {
  facets: Facet[];
  included: string[];
  excluded: string[];
  mode: "all" | "any";
  onToggle: (personId: string) => void;
  onExclude: (personId: string) => void;
  onModeChange: (mode: "all" | "any") => void;
  onClear?: () => void;
};

const MAX_INLINE_UNSELECTED = 6;

export function PeopleFilters({
  facets,
  included,
  excluded,
  mode,
  onToggle,
  onExclude,
  onModeChange,
  onClear,
}: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [failedAvatars, setFailedAvatars] = useState<Record<string, boolean>>({});
  const containerRef = useRef<HTMLElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => searchInputRef.current?.focus());
    const handlePointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const facetById = useMemo(() => new Map(facets.map((facet) => [facet.id, facet])), [facets]);

  const pinnedActive = useMemo<Facet[]>(() => {
    const ids = [...included, ...excluded];
    return ids.map((id) => facetById.get(id) ?? { id, name: "Selected person", count: 0 });
  }, [excluded, facetById, included]);

  const unselectedSorted = useMemo(() => {
    const activeIds = new Set([...included, ...excluded]);
    return facets
      .filter((facet) => !activeIds.has(facet.id))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [excluded, facets, included]);

  const inlineUnselected = useMemo(
    () => unselectedSorted.slice(0, MAX_INLINE_UNSELECTED),
    [unselectedSorted],
  );

  const allSortedFacets = useMemo<Facet[]>(() => {
    const seen = new Set(facets.map((facet) => facet.id));
    const extras = [...included, ...excluded]
      .filter((id) => !seen.has(id))
      .map((id) => ({ id, name: "Selected person", count: 0 }));
    const combined = [...facets, ...extras];
    const includedSet = new Set(included);
    const excludedSet = new Set(excluded);
    return combined.sort((a, b) => {
      const rank = (id: string) => (includedSet.has(id) ? 0 : excludedSet.has(id) ? 1 : 2);
      const diff = rank(a.id) - rank(b.id);
      if (diff !== 0) return diff;
      if (b.count !== a.count) return b.count - a.count;
      return a.name.localeCompare(b.name);
    });
  }, [excluded, facets, included]);

  const filteredFacets = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase();
    if (!needle) return allSortedFacets;
    return allSortedFacets.filter((facet) => facet.name.toLocaleLowerCase().includes(needle));
  }, [allSortedFacets, search]);

  if (!facets.length && !included.length && !excluded.length) return null;

  const activeCount = included.length + excluded.length;

  function handleClear() {
    if (onClear) {
      onClear();
      return;
    }
    for (const id of included) onToggle(id);
    for (const id of excluded) onExclude(id);
  }

  return (
    <section
      ref={containerRef}
      aria-label="People facets"
      className="relative flex shrink-0 items-center gap-2 border-b border-rule-grey/35 bg-sand-light/45 px-4 py-2 sm:px-6"
    >
      <span className="shrink-0 text-xs font-medium text-ink/60">People</span>
      <div
        className="flex h-7 shrink-0 items-center rounded-md border border-rule-grey/45 bg-white p-0.5"
        role="group"
        aria-label="People match mode"
      >
        {(["all", "any"] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            onClick={() => onModeChange(value)}
            className={`h-full rounded-sm px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
              mode === value ? "bg-warm-sand text-brick" : "text-ink/60 hover:text-ink"
            }`}
          >
            {value === "all" ? "All" : "Any"}
          </button>
        ))}
      </div>
      <span className="h-4 w-px shrink-0 bg-rule-grey/35" aria-hidden="true" />

      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {pinnedActive.map((facet) => {
          const isIncluded = included.includes(facet.id);
          const isExcluded = excluded.includes(facet.id);
          return (
            <span
              key={facet.id}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors ${
                isIncluded
                  ? "border-brick/45 bg-warm-sand text-brick"
                  : "border-brick/30 bg-brick/[0.06] text-ink/70"
              }`}
            >
              <button
                type="button"
                aria-pressed={isIncluded}
                onClick={() => (isExcluded ? onExclude(facet.id) : onToggle(facet.id))}
                className={`inline-flex items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-brick ${
                  isIncluded ? "font-semibold text-brick" : "line-through text-ink/70 hover:text-ink"
                }`}
              >
                <span className="max-w-[140px] truncate">{facet.name}</span>
                {facet.count > 0 ? (
                  <span className="font-mono text-[11px] tabular-nums opacity-70">{facet.count}</span>
                ) : null}
              </button>
              <span className="h-3 w-px bg-rule-grey/35" aria-hidden="true" />
              <button
                type="button"
                aria-label={`${isExcluded ? "Include" : "Exclude"} ${facet.name}`}
                onClick={() => onExclude(facet.id)}
                className="text-[11px] text-ink/55 transition-colors hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
              >
                {isExcluded ? "Include" : "Not"}
              </button>
            </span>
          );
        })}

        {inlineUnselected.map((facet) => (
          <span
            key={facet.id}
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-rule-grey/40 bg-white px-2.5 text-xs transition-colors hover:border-rule-grey/75 hover:bg-sand-light/60"
          >
            <button
              type="button"
              aria-pressed={false}
              onClick={() => onToggle(facet.id)}
              className="inline-flex items-center gap-1.5 text-ink/80 transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-brick"
            >
              <span className="max-w-[140px] truncate">{facet.name}</span>
              <span className="font-mono text-[11px] tabular-nums text-ink/45">{facet.count}</span>
            </button>
            <span className="h-3 w-px bg-rule-grey/35" aria-hidden="true" />
            <button
              type="button"
              aria-label={`Exclude ${facet.name}`}
              onClick={() => onExclude(facet.id)}
              className="text-[11px] text-ink/45 transition-colors hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
            >
              Not
            </button>
          </span>
        ))}
      </div>

      {allSortedFacets.length > 0 ? (
        <button
          type="button"
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={() => setOpen((current) => !current)}
          className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
            open
              ? "border-brick/50 bg-warm-sand text-brick"
              : "border-rule-grey/45 bg-white text-ink/80 hover:border-brick/40 hover:bg-warm-sand/60 hover:text-ink"
          }`}
        >
          <Search aria-hidden="true" className="size-3.5 text-ink/55" strokeWidth={1.75} />
          <span>All people</span>
          <span className="font-mono text-[11px] tabular-nums text-ink/55">({allSortedFacets.length})</span>
          {activeCount > 0 ? (
            <span className="rounded bg-brick px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums leading-none text-white">
              {activeCount}
            </span>
          ) : null}
          <ChevronDown
            aria-hidden="true"
            className={`size-3.5 text-ink/55 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
            strokeWidth={1.75}
          />
        </button>
      ) : null}

      {open ? (
        <div
          role="dialog"
          aria-label="Filter people"
          className="absolute right-4 top-full z-30 mt-1.5 w-[min(344px,calc(100vw-32px))] overflow-hidden rounded-xl border border-rule-grey/50 bg-white shadow-[0_12px_32px_rgba(34,34,34,0.08)] sm:right-6"
        >
          <div className="border-b border-rule-grey/30 p-2.5">
            <label className="flex h-9 items-center gap-2 rounded-md border border-rule-grey/45 bg-sand-light/60 px-2.5 transition-colors focus-within:border-brick focus-within:bg-white focus-within:ring-2 focus-within:ring-brick/12">
              <Search aria-hidden="true" className="size-3.5 shrink-0 text-ink/50" strokeWidth={1.75} />
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Filter people by name…"
                aria-label="Filter people by name"
                className="min-w-0 flex-1 bg-transparent text-xs text-ink outline-none placeholder:text-ink/45"
              />
              {search ? (
                <button
                  type="button"
                  aria-label="Clear people filter search"
                  onClick={() => setSearch("")}
                  className="grid size-5 shrink-0 place-items-center rounded text-ink/50 transition-colors hover:bg-sand-deep/50 hover:text-ink focus-visible:outline-2 focus-visible:outline-brick"
                >
                  <X aria-hidden="true" className="size-3" />
                </button>
              ) : null}
            </label>
          </div>

          <div className="max-h-72 overflow-y-auto p-1.5">
            {filteredFacets.length > 0 ? (
              <ul className="divide-y divide-rule-grey/15" aria-label="People directory">
                {filteredFacets.map((facet) => {
                  const isIncluded = included.includes(facet.id);
                  const isExcluded = excluded.includes(facet.id);
                  return (
                    <li key={facet.id} className="flex items-center justify-between gap-2 py-0.5">
                      <button
                        type="button"
                        aria-pressed={isIncluded}
                        onClick={() => onToggle(facet.id)}
                        className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
                          isIncluded
                            ? "bg-warm-sand font-semibold text-brick"
                            : isExcluded
                              ? "bg-brick/[0.05] text-ink/60 line-through"
                              : "text-ink/85 hover:bg-sand-light/70"
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          {failedAvatars[facet.id] ? (
                            <span
                              aria-hidden="true"
                              className="grid size-5 shrink-0 place-items-center rounded-full border border-rule-grey/35 bg-warm-sand font-mono text-[10px] font-semibold leading-none text-brick"
                            >
                              {personInitials(facet.name)}
                            </span>
                          ) : (
                            <Image
                              src={`/api/faces/people/${encodeURIComponent(facet.id)}/avatar`}
                              alt=""
                              width={20}
                              height={20}
                              unoptimized
                              onError={() =>
                                setFailedAvatars((current) =>
                                  current[facet.id] ? current : { ...current, [facet.id]: true },
                                )
                              }
                              className="size-5 shrink-0 rounded-full border border-rule-grey/35 bg-warm-sand object-cover"
                            />
                          )}
                          <span className="truncate">{facet.name}</span>
                        </span>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink/50">
                          {facet.count}
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label={`${isExcluded ? "Include" : "Exclude"} ${facet.name}`}
                        onClick={() => onExclude(facet.id)}
                        className={`shrink-0 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
                          isExcluded
                            ? "border-brick/40 bg-brick/[0.06] text-brick hover:bg-warm-sand"
                            : "border-transparent text-ink/50 hover:border-rule-grey/40 hover:bg-sand-light hover:text-brick"
                        }`}
                      >
                        {isExcluded ? "Include" : "Not"}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="px-3 py-6 text-center text-xs text-ink/55">
                No people match “{search.trim()}”.
              </p>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-rule-grey/30 bg-sand-light/45 px-3 py-2 text-[11px] text-ink/60">
            <span className="font-mono tabular-nums">
              Showing {filteredFacets.length} of {allSortedFacets.length} people
            </span>
            {activeCount > 0 ? (
              <button
                type="button"
                onClick={handleClear}
                className="font-medium text-brick underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-brick"
              >
                Clear selection
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
