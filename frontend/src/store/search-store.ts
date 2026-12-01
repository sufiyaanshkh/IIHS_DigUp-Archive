import { create } from "zustand";
import type { SearchMode } from "@/lib/archive-types";

type SearchStore = {
  query: string;
  mode: SearchMode;
  naturalPeople: boolean;
  people: string[];
  excludePeople: string[];
  peopleMode: "all" | "any";
  setQuery: (query: string) => void;
  setMode: (mode: SearchMode) => void;
  setNaturalPeople: (enabled: boolean) => void;
  setPeople: (people: string[]) => void;
  setExcludePeople: (people: string[]) => void;
  setPeopleMode: (mode: "all" | "any") => void;
};

export const useSearchStore = create<SearchStore>((set) => ({
  query: "",
  mode: "hybrid",
  naturalPeople: false,
  people: [],
  excludePeople: [],
  peopleMode: "all",
  setQuery: (query) => set({ query }),
  setMode: (mode) => set({ mode }),
  setNaturalPeople: (naturalPeople) => set({ naturalPeople }),
  setPeople: (people) => set({ people }),
  setExcludePeople: (excludePeople) => set({ excludePeople }),
  setPeopleMode: (peopleMode) => set({ peopleMode }),
}));
