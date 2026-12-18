"use client";

import dynamic from "next/dynamic";
import Image from "next/image";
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

const MediaLightbox = dynamic(
  () => import("./media-lightbox").then((mod) => mod.MediaLightbox),
  { ssr: false },
);

const pageSize = 100;

function personInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function CoOccurrenceAvatar({ personId, name }: { personId: string; name: string }) {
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

export function PersonGalleryShell({ user, personId }: { user: AuthenticatedUser; personId: string }) {
  const allowed = ["SUPER_ADMIN", "ADMIN", "REVIEWER"].includes(user.role);
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<"all" | "image" | "video">("all");
  const [modifiedFrom, setModifiedFrom] = useState("");
  const [modifiedTo, setModifiedTo] = useState("");
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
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
  const coOccurrences = useMemo(() => {
    const counts = new Map<string, { id: string; name: string; count: number }>();
    for (const item of results) {
      for (const matched of item.people ?? []) {
        if (matched.id === personId) continue;
        const existing = counts.get(matched.id);
        if (existing) {
          existing.count += 1;
        } else {
          counts.set(matched.id, { id: matched.id, name: matched.name, count: 1 });
        }
      }
    }
    for (const facet of query.data?.people_facets ?? []) {
      if (facet.id === personId || facet.count <= 0) continue;
      const existing = counts.get(facet.id);
      if (!existing || facet.count > existing.count) {
        counts.set(facet.id, { id: facet.id, name: facet.name, count: facet.count });
      }
    }
    return Array.from(counts.values())
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, 10);
  }, [personId, query.data?.people_facets, results]);
  const selected = results.find((result) => result.id === selectedId) ?? null;

  function openLightboxFor(id: string) {
    const idx = results.findIndex((item) => item.id === id);
    if (idx >= 0) setLightboxIndex(idx);
  }
  const metadata = useQuery({
    queryKey: ["archive-media", selected?.id],
    queryFn: () => archiveApi.mediaMetadata(selected!.id),
    enabled: Boolean(selected),
    retry: false,
  });
  const imageMetadata = useQuery({
    queryKey: ["archive-image-metadata", selected?.id],
    queryFn: () => archiveApi.imageMetadata(selected!.id),
    enabled: selected?.kind === "image" || selected?.kind === "screenshot" || selected?.kind === "video",
    retry: false,
  });

  if (!allowed) return <main className="p-8 text-sm text-brick">You are not allowed to search by person.</main>;
  if (people.isLoading) return <main role="status" className="p-8 text-sm text-ink/65">Loading person appearances…</main>;
  if (people.isError || !person) return <main role="alert" className="p-8 text-sm text-ink/65">Person search is unavailable.</main>;

  return <main className="min-h-dvh bg-sand-deep/65 p-2 sm:p-3">
    <section className="mx-auto flex min-h-[calc(100dvh-16px)] max-w-[1500px] flex-col overflow-hidden rounded-xl border border-rule-grey/60 bg-white shadow-[0_12px_40px_rgba(34,34,34,0.09)] sm:min-h-[calc(100dvh-24px)]">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-rule-grey/45 bg-sand-light/45 px-5 py-4 sm:px-6">
        <div>
          <Link href="/archive" className="text-xs font-medium text-brick underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-brick">← Back to archive search</Link>
          <h1 className="mt-1.5 font-serif text-2xl font-normal tracking-[-0.02em] text-ink">{person?.display_name ?? "Person appearances"}</h1>
          <p className="mt-1 font-mono text-xs tabular-nums text-ink/65">{query.data?.total ?? 0} appearances</p>
        </div>
        <div className="flex flex-wrap items-end gap-2.5">
          <label className="text-xs font-medium text-ink/70">Kind
            <select value={kind} onChange={(event) => { setKind(event.target.value as typeof kind); setOffset(0); setSelectedId(null); setLightboxIndex(null); }}
              className="mt-1 block h-9 rounded-md border border-rule-grey/55 bg-white px-2.5 text-sm text-ink transition-colors hover:border-rule-grey focus-visible:outline-2 focus-visible:outline-brick">
              <option value="all">All media</option><option value="image">Images</option><option value="video">Videos</option>
            </select>
          </label>
          <label className="text-xs font-medium text-ink/70">From (UTC)
            <input type="date" value={modifiedFrom} max={modifiedTo || undefined}
              onChange={(event) => { setModifiedFrom(event.target.value); setOffset(0); setSelectedId(null); setLightboxIndex(null); }}
              className="mt-1 block h-9 rounded-md border border-rule-grey/55 bg-white px-2.5 font-mono text-sm tabular-nums text-ink outline-none transition-colors focus:border-brick focus:ring-2 focus:ring-brick/12" />
          </label>
          <label className="text-xs font-medium text-ink/70">To (UTC)
            <input type="date" value={modifiedTo} min={modifiedFrom || undefined}
              onChange={(event) => { setModifiedTo(event.target.value); setOffset(0); setSelectedId(null); setLightboxIndex(null); }}
              className="mt-1 block h-9 rounded-md border border-rule-grey/55 bg-white px-2.5 font-mono text-sm tabular-nums text-ink outline-none transition-colors focus:border-brick focus:ring-2 focus:ring-brick/12" />
          </label>
        </div>
      </header>
      {coOccurrences.length > 0 ? (
        <section
          aria-label="Often photographed with"
          className="flex flex-wrap items-center gap-2 border-b border-rule-grey/40 bg-sand-light/35 px-5 py-2.5 sm:px-6"
        >
          <span className="shrink-0 text-xs font-medium text-ink/60">Often photographed with…</span>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            {coOccurrences.map((co) => (
              <Link
                key={co.id}
                href={`/people/${encodeURIComponent(co.id)}`}
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-rule-grey/40 bg-white px-2 text-xs text-ink transition-colors hover:border-brick/45 hover:bg-warm-sand/60 hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
              >
                <CoOccurrenceAvatar personId={co.id} name={co.name} />
                <span className="max-w-[140px] truncate font-medium">{co.name}</span>
                <span className="font-mono text-[11px] tabular-nums text-ink/50">{co.count}</span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}
      {query.isError ? <p role="alert" className="p-6 text-sm text-brick">{query.error instanceof Error ? query.error.message : "Appearances could not be loaded."}</p>
            : <div className="flex min-h-0 flex-1 overflow-hidden">
              <section aria-label="Person appearances" className={`${previewOpen && selected ? "hidden xl:block" : "block"} min-w-0 flex-1 overflow-auto bg-white`}>
              {rejectMatch.error instanceof Error ? <p role="alert" className="border-b border-rule-grey/40 bg-brick/[0.06] px-4 py-2 text-xs text-brick sm:px-6">{rejectMatch.error.message}</p> : null}
                <ResultsGrid results={results} selectedId={selected?.id ?? ""} canRejectPersonMatch={allowed}
                  onRejectPersonMatch={(result, matchedPersonId) => rejectMatch.mutate({ handle: result.id, matchedPersonId })}
                  onSelect={(result) => { setSelectedId(result.id); setPreviewOpen(true); }}
                  onNavigate={(result) => { setSelectedId(result.id); setPreviewOpen(true); }}
                  onOpenLightbox={(result) => { setSelectedId(result.id); setPreviewOpen(true); openLightboxFor(result.id); }}
                  query={person.display_name}
                  loading={query.isLoading} error={null} showExamples={false} onExample={() => {}}
                  showVideoMomentAction />
                <div className="flex items-center justify-center gap-3 border-t border-rule-grey/40 bg-sand-light/45 p-4">
                  <Button type="button" variant="outline" size="small" className="h-9" disabled={!offset || query.isFetching}
                    onClick={() => { setOffset(Math.max(0, offset - pageSize)); setSelectedId(null); setLightboxIndex(null); }}>Previous</Button>
                  <span className="font-mono text-xs tabular-nums text-ink/65">{Math.min(offset + 1, query.data?.total ?? 0)}–{Math.min(offset + results.length, query.data?.total ?? 0)} of {query.data?.total ?? 0}</span>
                  <Button type="button" variant="outline" size="small" className="h-9" disabled={offset + results.length >= (query.data?.total ?? 0) || query.isFetching}
                    onClick={() => { setOffset(offset + pageSize); setSelectedId(null); setLightboxIndex(null); }}>Next</Button>
                </div>
              </section>
              {previewOpen && selected ? <aside aria-label="Selected appearance" className="flex w-full shrink-0 flex-col overflow-auto border-l border-rule-grey/45 xl:w-[min(38vw,480px)]">
                <button type="button" className="min-h-11 border-b border-rule-grey/40 bg-sand-light/70 px-5 text-left text-sm font-medium text-brick transition-colors hover:bg-warm-sand focus-visible:outline-2 focus-visible:outline-brick xl:hidden"
                  onClick={() => setPreviewOpen(false)}>← Back to appearances</button>
                <PreviewPane
                  key={selected.id}
                  result={selected}
                  metadata={metadata.data}
                  metadataLoading={metadata.isLoading}
                  metadataError={metadata.error instanceof Error ? metadata.error.message : null}
                  imageMetadata={imageMetadata.data}
                  imageMetadataLoading={imageMetadata.isLoading}
                  imageMetadataError={imageMetadata.error instanceof Error ? imageMetadata.error.message : null}
                  onOpenLightbox={() => openLightboxFor(selected.id)}
                />
              </aside> : null}
            </div>}
    </section>
    {lightboxIndex !== null && results.length > 0 ? (
      <MediaLightbox
        results={results}
        activeIndex={Math.min(lightboxIndex, results.length - 1)}
        onChangeIndex={(nextIndex) => {
          setLightboxIndex(nextIndex);
          const nextItem = results[nextIndex];
          if (nextItem) setSelectedId(nextItem.id);
        }}
        onClose={() => setLightboxIndex(null)}
        facesEnabled={allowed}
      />
    ) : null}
  </main>;
}
