"use client";

import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { PreviewPane } from "@/components/archive/preview-pane";
import { ResultsGrid } from "@/components/archive/results-grid";
import { Button } from "@/components/ui/button";
import { archiveApi } from "@/lib/archive-api";
import { facesApi } from "@/lib/faces-api";
import { toArchiveResult, type SearchKind } from "@/lib/archive-types";
import type { AuthenticatedUser } from "@/lib/server-session";

const pageSize = 100;

export function PersonGalleryShell({ user, personId }: { user: AuthenticatedUser; personId: string }) {
  const allowed = ["SUPER_ADMIN", "ADMIN", "REVIEWER"].includes(user.role);
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<"all" | "image" | "video">("all");
  const [modifiedFrom, setModifiedFrom] = useState("");
  const [modifiedTo, setModifiedTo] = useState("");
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const people = useQuery({ queryKey: ["face-search-people"], queryFn: facesApi.searchPeople, enabled: allowed, retry: false });
  const person = people.data?.find((item) => item.id === personId);
  const rejectMatch = useMutation({
    mutationFn: ({ handle, matchedPersonId }: { handle: string; matchedPersonId: string }) =>
      archiveApi.rejectPersonMatch(handle, matchedPersonId),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ["person-gallery", personId] }); },
  });
  const kinds: SearchKind[] | null = kind === "all" ? null : kind === "image" ? ["image", "screenshot"] : ["video"];
  const query = useQuery({
    queryKey: ["person-gallery", personId, kind, modifiedFrom, modifiedTo, offset],
    queryFn: ({ signal }) => archiveApi.search("", "hybrid", "archive", kinds, pageSize, false, signal, {
      people: [personId],
      offset,
      ...(modifiedFrom ? { modified_from: modifiedFrom } : {}),
      ...(modifiedTo ? { modified_to: modifiedTo } : {}),
    }),
    enabled: allowed && Boolean(person),
    retry: false,
  });
  const results = useMemo(() => query.data?.hits.map(toArchiveResult) ?? [], [query.data]);
  const selected = results.find((result) => result.id === selectedId) ?? null;

  if (!allowed) return <main className="p-8 text-sm text-brick">You are not allowed to search by person.</main>;
  if (people.isLoading) return <main role="status" className="p-8 text-sm text-ink/65">Loading person appearances…</main>;
  if (people.isError || !person) return <main role="alert" className="p-8 text-sm text-ink/65">Person search is unavailable.</main>;

  return <main className="min-h-dvh bg-sand-deep/70 p-3">
    <section className="mx-auto flex min-h-[calc(100dvh-24px)] max-w-[1500px] flex-col overflow-hidden rounded-xl border border-rule-grey/70 bg-white shadow-[0_18px_60px_rgba(34,34,34,0.14)]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-rule-grey/50 px-5 py-4">
        <div>
          <Link href="/archive" className="text-xs font-medium text-brick hover:underline">← Back to archive search</Link>
          <h1 className="mt-2 text-xl font-semibold text-ink">{person?.display_name ?? "Person appearances"}</h1>
          <p className="mt-1 text-sm text-ink/60">{query.data?.total ?? 0} appearances</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-ink/70">Kind
            <select value={kind} onChange={(event) => { setKind(event.target.value as typeof kind); setOffset(0); setSelectedId(null); }}
              className="mt-1 block h-9 rounded-md border border-rule-grey/50 bg-white px-2 text-sm text-ink">
              <option value="all">All media</option><option value="image">Images</option><option value="video">Videos</option>
            </select>
          </label>
          <label className="text-xs text-ink/70">From (UTC)
            <input type="date" value={modifiedFrom} max={modifiedTo || undefined}
              onChange={(event) => { setModifiedFrom(event.target.value); setOffset(0); setSelectedId(null); }}
              className="mt-1 block h-9 rounded-md border border-rule-grey/50 bg-white px-2 text-sm text-ink" />
          </label>
          <label className="text-xs text-ink/70">To (UTC)
            <input type="date" value={modifiedTo} min={modifiedFrom || undefined}
              onChange={(event) => { setModifiedTo(event.target.value); setOffset(0); setSelectedId(null); }}
              className="mt-1 block h-9 rounded-md border border-rule-grey/50 bg-white px-2 text-sm text-ink" />
          </label>
        </div>
      </header>
      {query.isError ? <p role="alert" className="p-6 text-sm text-brick">{query.error instanceof Error ? query.error.message : "Appearances could not be loaded."}</p>
            : <div className="flex min-h-0 flex-1 overflow-hidden">
              <section aria-label="Person appearances" className={`${previewOpen && selected ? "hidden xl:block" : "block"} min-w-0 flex-1 overflow-auto`}>
              {rejectMatch.error instanceof Error ? <p role="alert" className="border-b border-rule-grey/40 px-4 py-2 text-sm text-brick">{rejectMatch.error.message}</p> : null}
                <ResultsGrid results={results} selectedId={selected?.id ?? ""} canRejectPersonMatch={allowed}
                  onRejectPersonMatch={(result, matchedPersonId) => rejectMatch.mutate({ handle: result.id, matchedPersonId })}
                  onSelect={(result) => { setSelectedId(result.id); setPreviewOpen(true); }}
                  onNavigate={(result) => { setSelectedId(result.id); setPreviewOpen(true); }} query={person.display_name}
                  loading={query.isLoading} error={null} showExamples={false} onExample={() => {}}
                  showVideoMomentAction />
                <div className="flex items-center justify-center gap-3 border-t border-rule-grey/40 p-4">
                  <Button type="button" variant="outline" size="small" disabled={!offset || query.isFetching}
                    onClick={() => { setOffset(Math.max(0, offset - pageSize)); setSelectedId(null); }}>Previous</Button>
                  <span className="text-xs text-ink/60">{Math.min(offset + 1, query.data?.total ?? 0)}–{Math.min(offset + results.length, query.data?.total ?? 0)} of {query.data?.total ?? 0}</span>
                  <Button type="button" variant="outline" size="small" disabled={offset + results.length >= (query.data?.total ?? 0) || query.isFetching}
                    onClick={() => { setOffset(offset + pageSize); setSelectedId(null); }}>Next</Button>
                </div>
              </section>
              {previewOpen && selected ? <aside aria-label="Selected appearance" className="flex w-full shrink-0 flex-col overflow-auto border-l border-rule-grey/40 xl:w-[min(38vw,480px)]">
                <button type="button" className="min-h-11 border-b border-rule-grey/40 px-5 text-left text-sm font-medium text-brick xl:hidden"
                  onClick={() => setPreviewOpen(false)}>← Back to appearances</button>
                <PreviewPane result={selected} metadataLoading={false} metadataError={null}
                  imageMetadataLoading={false} imageMetadataError={null} />
              </aside> : null}
            </div>}
    </section>
  </main>;
}
