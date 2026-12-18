"use client";

import Image from "next/image";
import { useState } from "react";

type SearchPerson = { id: string; display_name: string };

function personInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function SuggestionAvatar({ personId, name }: { personId: string; name: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span
        aria-hidden="true"
        className="grid size-5 shrink-0 place-items-center rounded-full border border-rule-grey/35 bg-warm-sand font-mono text-[10px] font-semibold leading-none text-brick"
      >
        {personInitials(name)}
      </span>
    );
  }
  return (
    <Image
      src={`/api/faces/people/${encodeURIComponent(personId)}/avatar`}
      alt=""
      width={20}
      height={20}
      unoptimized
      onError={() => setFailed(true)}
      className="size-5 shrink-0 rounded-full border border-rule-grey/35 bg-warm-sand object-cover"
    />
  );
}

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
    <div className="relative order-last flex basis-full flex-wrap items-center gap-1.5 px-0.5 sm:order-none sm:basis-auto">
      {included.concat(excluded).map((personId) => {
        const person = people.find((item) => item.id === personId);
        const isExcluded = excluded.includes(personId);
        return (
          <span key={personId} className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium ${isExcluded ? "border-brick/30 bg-brick/[0.06] text-brick" : "border-brick/35 bg-warm-sand text-ink"}`}>
            <span>{person?.display_name ?? "Unavailable person"}{isExcluded ? " · excluded" : ""}</span>
            <button type="button" aria-label={isExcluded ? `Include ${person?.display_name ?? "person"}` : `Exclude ${person?.display_name ?? "person"}`}
              onClick={() => onExclude(personId)} className="text-[11px] font-semibold text-brick underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-brick">
              {isExcluded ? "Include" : "Exclude"}
            </button>
            <button type="button" aria-label={`Remove ${person?.display_name ?? "person"} filter`}
              onClick={() => onRemove(personId)} className="ml-0.5 grid size-4 place-items-center rounded-sm text-ink/60 transition-colors hover:bg-ink/10 hover:text-ink focus-visible:outline-2 focus-visible:outline-brick">×</button>
          </span>
        );
      })}
      {suggestion ? <button type="button"
        onClick={() => { onQueryChange(query.replace(new RegExp(escapeRegExp(suggestion.display_name), "i"), "").replace(/\s+/g, " ").trim()); onAdd(suggestion.id); }}
        className="h-7 rounded-md border border-brick/35 bg-sand-light/80 px-2.5 text-xs font-medium text-brick transition-colors hover:bg-warm-sand focus-visible:outline-2 focus-visible:outline-brick">
        Filter to {suggestion.display_name}?
      </button> : null}
      {open ? <div role="listbox" aria-label="People search suggestions" className="absolute left-0 top-full z-30 mt-1.5 max-h-64 w-72 overflow-auto rounded-xl border border-rule-grey/50 bg-white p-1.5 shadow-[0_12px_32px_rgba(34,34,34,0.08)]">
        <div className="flex items-center justify-between px-2.5 py-1.5 text-[11px] text-ink/55">
          <span>Enrolled people{filter ? ` matching “${filter}”` : ""}</span>
          <span className="font-mono">↑↓ · Enter</span>
        </div>
        {options.length ? options.map((person, index) => (
          <button key={person.id} type="button" role="option" aria-selected={index === activeIndex}
            onMouseEnter={() => onSelectIndex(index)} onClick={() => onAdd(person.id)}
            className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-sm transition-colors ${index === activeIndex ? "bg-warm-sand font-medium text-ink" : "text-ink/80 hover:bg-sand-light"}`}>
            <span className="flex min-w-0 items-center gap-2">
              <SuggestionAvatar personId={person.id} name={person.display_name} />
              <span className="truncate">{person.display_name}</span>
            </span>
            <span className="shrink-0 text-[11px] font-medium text-brick/80">+ Filter</span>
          </button>
        )) : <p className="px-2.5 py-2 text-sm text-ink/60">No eligible people found.</p>}
        <button type="button" onClick={onClose} className="mt-1 block w-full border-t border-rule-grey/35 px-2.5 pt-1.5 pb-1 text-left text-xs text-ink/60 transition-colors hover:text-ink">Close people picker</button>
      </div> : null}
    </div>
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
