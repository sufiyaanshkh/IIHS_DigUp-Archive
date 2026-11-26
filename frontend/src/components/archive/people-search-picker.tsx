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
    <div className="order-last flex basis-full flex-wrap items-center gap-2 px-1 sm:order-none sm:basis-auto">
      {included.concat(excluded).map((personId) => {
        const person = people.find((item) => item.id === personId);
        const isExcluded = excluded.includes(personId);
        return (
          <span key={personId} className="inline-flex items-center gap-1 rounded-full bg-warm-sand px-2.5 py-1 text-xs text-ink">
            {person?.display_name ?? "Unavailable person"}{isExcluded ? " · excluded" : ""}
            <button type="button" aria-label={isExcluded ? `Include ${person?.display_name ?? "person"}` : `Exclude ${person?.display_name ?? "person"}`}
              onClick={() => onExclude(personId)} className="font-semibold text-brick focus-visible:outline-2 focus-visible:outline-brick">
              {isExcluded ? "Include" : "Exclude"}
            </button>
            <button type="button" aria-label={`Remove ${person?.display_name ?? "person"} filter`}
              onClick={() => onRemove(personId)} className="ml-1 text-ink/60 focus-visible:outline-2 focus-visible:outline-brick">×</button>
          </span>
        );
      })}
      {suggestion ? <button type="button"
        onClick={() => { onQueryChange(query.replace(new RegExp(escapeRegExp(suggestion.display_name), "i"), "").replace(/\s+/g, " ").trim()); onAdd(suggestion.id); }}
        className="rounded-full border border-brick/30 px-2.5 py-1 text-xs text-brick hover:bg-warm-sand focus-visible:outline-2 focus-visible:outline-brick">
        Filter to {suggestion.display_name}?
      </button> : null}
      {open ? <div role="listbox" aria-label="People search suggestions" className="z-20 max-h-56 w-full max-w-sm overflow-auto rounded-md border border-rule-grey/60 bg-white p-1 shadow-lg">
        {options.length ? options.map((person, index) => (
          <button key={person.id} type="button" role="option" aria-selected={index === activeIndex}
            onMouseEnter={() => onSelectIndex(index)} onClick={() => onAdd(person.id)}
            className={`block w-full rounded px-3 py-2 text-left text-sm ${index === activeIndex ? "bg-warm-sand text-ink" : "text-ink/75 hover:bg-sand-light"}`}>
            {person.display_name}
          </button>
        )) : <p className="px-3 py-2 text-sm text-ink/60">No eligible people found.</p>}
        <button type="button" onClick={onClose} className="block w-full px-3 py-2 text-left text-xs text-ink/55">Close people picker</button>
      </div> : null}
    </div>
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
