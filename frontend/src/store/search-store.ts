import { create } from "zustand";
import type { SearchMode } from "@/lib/archive-types";

type SearchStore = {
  query: string;
  mode: SearchMode;
  people: string[];
  excludePeople: string[];
  peopleMode: "all" | "any";
  setQuery: (query: string) => void;
  setMode: (mode: SearchMode) => void;
  setPeople: (people: string[]) => void;
  setExcludePeople: (people: string[]) => void;
  setPeopleMode: (mode: "all" | "any") => void;
};

export const useSearchStore = create<SearchStore>((set) => ({
  query: "",
  mode: "hybrid",
  people: [],
  excludePeople: [],
  peopleMode: "all",
  setQuery: (query) => set({ query }),
  setMode: (mode) => set({ mode }),
  setPeople: (people) => set({ people }),
  setExcludePeople: (excludePeople) => set({ excludePeople }),
  setPeopleMode: (peopleMode) => set({ peopleMode }),
}));
