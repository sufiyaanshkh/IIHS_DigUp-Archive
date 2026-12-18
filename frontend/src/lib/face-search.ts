export type FaceSearchUrlState = {
  people: string[];
  excludePeople: string[];
  peopleMode: "all" | "any";
};
export type WidenedSearch = { limited_to_top?: boolean; widened_to?: number };

export function personSearchBanner(result: WidenedSearch): string | null {
  return result.limited_to_top && result.widened_to
    ? `Showing matches within the top ${result.widened_to.toLocaleString()} text results.`
    : null;
}

export function parseFaceSearchUrl(search: string): FaceSearchUrlState {
  const params = new URLSearchParams(search);
  const people = [...new Set(params.getAll("person").filter(Boolean))].slice(0, 10);
  const included = new Set(people);
  const excludePeople = [...new Set(params.getAll("exclude_person").filter((id) => id && !included.has(id)))].slice(0, 10);
  return {
    people,
    excludePeople,
    peopleMode: params.get("people_mode") === "any" ? "any" : "all",
  };
}

export function replaceFaceSearchUrl(search: string, state: FaceSearchUrlState): string {
  const params = new URLSearchParams(search);
  for (const key of ["q", "person", "exclude_person", "people_mode"]) params.delete(key);
  for (const person of state.people) params.append("person", person);
  for (const person of state.excludePeople) params.append("exclude_person", person);
  if (state.people.length && state.peopleMode === "any") params.set("people_mode", "any");
  return params.toString();
}

export function trailingPersonMention(value: string): { query: string; filter: string } | null {
  const match = /(?:^|\s)@([^\s@]*)$/.exec(value);
  if (!match) return null;
  return {
    query: value.slice(0, match.index).trimEnd(),
    filter: match[1],
  };
}

export function trailingNameToken(value: string): { query: string; token: string } | null {
  const match = /(?:^|[\s_])([A-Za-z][A-Za-z0-9'-]{1,})$/.exec(value);
  if (!match) return null;
  return {
    query: value.slice(0, match.index).trimEnd(),
    token: match[1],
  };
}

export function removePersonName(query: string, name: string): string {
  const index = query.toLocaleLowerCase().indexOf(name.toLocaleLowerCase());
  return index < 0
    ? query
    : `${query.slice(0, index)} ${query.slice(index + name.length)}`.replace(/\s+/g, " ").trim();
}
