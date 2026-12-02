"use client";

type SearchPerson = { id: string; display_name: string };

type Props = {
  enabled: boolean;
  people: SearchPerson[];
  query: string;
  included: string[];
  excluded: string[];
  open: boolean;
  filter: string;
  activeIndex: number;
  onAdd: (personId: string) => void;
  onExclude: (personId: string) => void;
  onRemove: (personId: string) => void;
  onSelectIndex: (index: number) => void;
  onClose: () => void;
  onQueryChange: (query: string) => void;
};

export function PeopleSearchPicker({
  enabled, people, query, included, excluded, open, filter, activeIndex,
  onAdd, onExclude, onRemove, onSelectIndex, onClose, onQueryChange,
}: Props) {
  if (!enabled) return null;

  const options = people.filter((person) =>
    person.display_name.toLocaleLowerCase().includes(filter.toLocaleLowerCase())
    && !included.includes(person.id) && !excluded.includes(person.id),
  ).slice(0, 8);
  const suggestion = !included.length && !excluded.length
    ? [...people].sort((a, b) => b.display_name.length - a.display_name.length)
      .find((person) => query.toLocaleLowerCase().includes(person.display_name.toLocaleLowerCase()))
    : undefined;

  return (
    <div className="relative order-last flex basis-full flex-wrap items-center gap-2 px-1 sm:order-none sm:basis-auto">
      {included.concat(excluded).map((personId) => {
        const person = people.find((item) => item.id === personId);
        const isExcluded = excluded.includes(personId);
        return (
          <span key={personId} className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${isExcluded ? "border-brick/35 bg-[#fff6f3] text-brick" : "border-brick/25 bg-warm-sand text-ink"}`}>
            <span>{person?.display_name ?? "Unavailable person"}{isExcluded ? " · excluded" : ""}</span>
            <button type="button" aria-label={isExcluded ? `Include ${person?.display_name ?? "person"}` : `Exclude ${person?.display_name ?? "person"}`}
              onClick={() => onExclude(personId)} className="text-[11px] font-semibold text-brick hover:underline focus-visible:outline-2 focus-visible:outline-brick">
              {isExcluded ? "Include" : "Exclude"}
            </button>
            <button type="button" aria-label={`Remove ${person?.display_name ?? "person"} filter`}
              onClick={() => onRemove(personId)} className="ml-0.5 grid size-4 place-items-center rounded-full text-ink/60 hover:bg-black/10 hover:text-ink focus-visible:outline-2 focus-visible:outline-brick">×</button>
          </span>
        );
      })}
      {suggestion ? <button type="button"
        onClick={() => { onQueryChange(query.replace(new RegExp(escapeRegExp(suggestion.display_name), "i"), "").replace(/\s+/g, " ").trim()); onAdd(suggestion.id); }}
        className="rounded-full border border-brick/35 bg-white px-2.5 py-1 text-xs font-medium text-brick shadow-xs hover:bg-warm-sand focus-visible:outline-2 focus-visible:outline-brick">
        Filter to {suggestion.display_name}?
      </button> : null}
      {open ? <div role="listbox" aria-label="People search suggestions" className="absolute left-0 top-full z-30 mt-1.5 max-h-64 w-72 overflow-auto rounded-lg border border-rule-grey/60 bg-white p-1.5 shadow-xl">
        <div className="flex items-center justify-between px-2.5 py-1 text-[11px] text-ink/50">
          <span>Enrolled people{filter ? ` matching “${filter}”` : ""}</span>
          <span>↑↓ · Enter</span>
        </div>
        {options.length ? options.map((person, index) => (
          <button key={person.id} type="button" role="option" aria-selected={index === activeIndex}
            onMouseEnter={() => onSelectIndex(index)} onClick={() => onAdd(person.id)}
            className={`flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-sm transition-colors ${index === activeIndex ? "bg-warm-sand font-medium text-ink" : "text-ink/80 hover:bg-sand-light"}`}>
            <span className="truncate">{person.display_name}</span>
            <span className="text-[11px] text-brick/80">+ Filter</span>
          </button>
        )) : <p className="px-2.5 py-2 text-sm text-ink/60">No eligible people found.</p>}
        <button type="button" onClick={onClose} className="mt-1 block w-full border-t border-rule-grey/30 px-2.5 pt-1.5 pb-1 text-left text-xs text-ink/55 hover:text-ink">Close people picker</button>
      </div> : null}
    </div>
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
