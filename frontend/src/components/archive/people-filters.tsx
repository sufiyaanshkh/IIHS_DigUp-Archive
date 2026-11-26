"use client";

type Facet = { id: string; name: string; count: number };

type Props = {
  facets: Facet[];
  included: string[];
  excluded: string[];
  mode: "all" | "any";
  onToggle: (personId: string) => void;
  onExclude: (personId: string) => void;
  onModeChange: (mode: "all" | "any") => void;
};

export function PeopleFilters({ facets, included, excluded, mode, onToggle, onExclude, onModeChange }: Props) {
  if (!facets.length && !included.length && !excluded.length) return null;
  return (
    <section aria-label="People facets" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-rule-grey/40 px-4 py-2 sm:px-6">
      <span className="text-xs font-semibold uppercase tracking-wide text-ink/55">People</span>
      <div className="flex rounded-md border border-rule-grey/50 p-0.5" role="group" aria-label="People match mode">
        {(["all", "any"] as const).map((value) => <button key={value} type="button" aria-pressed={mode === value}
          onClick={() => onModeChange(value)} className={`rounded px-2 py-1 text-xs ${mode === value ? "bg-warm-sand text-ink" : "text-ink/60"}`}>
          {value === "all" ? "All" : "Any"}
        </button>)}
      </div>
      {facets.map((facet) => {
        const isIncluded = included.includes(facet.id);
        const isExcluded = excluded.includes(facet.id);
        return <span key={facet.id} className="inline-flex items-center gap-1 rounded-full border border-rule-grey/50 px-2.5 py-1 text-xs">
          <button type="button" aria-pressed={isIncluded} onClick={() => onToggle(facet.id)}
            className={isIncluded ? "font-semibold text-brick" : "text-ink/75"}>
            {facet.name} <span className="text-ink/50">{facet.count}</span>
          </button>
          <button type="button" aria-label={`${isExcluded ? "Include" : "Exclude"} ${facet.name}`}
            onClick={() => onExclude(facet.id)} className="text-ink/50 hover:text-brick">
            {isExcluded ? "Include" : "Not"}
          </button>
        </span>;
      })}
    </section>
  );
}
