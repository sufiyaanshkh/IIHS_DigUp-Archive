"use client";

import dynamic from "next/dynamic";
import Image from "next/image";
import Link from "next/link";
import { AudioLines, Code2, FileText, Image as ImageIcon, Search, Video } from "lucide-react";
import { useState } from "react";
import type { ArchiveResult } from "@/lib/archive-types";

const ArchiveHairline = dynamic(
  () => import("@/components/ui/archive-hairline").then((mod) => mod.ArchiveHairline),
);

type Props = {
  results: ArchiveResult[];
  selectedId: string;
  onSelect: (result: ArchiveResult) => void;
  onNavigate: (result: ArchiveResult) => void;
  query: string;
  loading: boolean;
  error: string | null;
  showExamples: boolean;
  onExample: (query: string) => void;
  canRejectPersonMatch?: boolean;
  onRejectPersonMatch?: (result: ArchiveResult, personId: string) => void;
  showVideoMomentAction?: boolean;
};

const kindIcon = {
  image: ImageIcon,
  document: FileText,
  video: Video,
  audio: AudioLines,
  screenshot: ImageIcon,
  code: Code2,
};

const examples = [
  { text: "a screenshot of an error message", kind: "screenshot" },
  { text: "receipt", kind: "document" },
  { text: "whiteboard notes", kind: "image" },
  { text: "someone laughing", kind: "audio" },
  { text: "a dog on the beach", kind: "video" },
  { text: "slides about the budget", kind: "document" },
] as const;

export function ResultsGrid({ results, selectedId, onSelect, onNavigate, query, loading, error, showExamples, onExample, canRejectPersonMatch = false, onRejectPersonMatch, showVideoMomentAction = false }: Props) {
  if (loading && !results.length) {
    return <div className="flex min-h-full items-center justify-center px-6 text-sm text-ink/60" role="status">Searching the archive…</div>;
  }
  if (error) {
    return (
      <div className="flex min-h-full flex-col items-center justify-center px-6 py-12 text-center" role="alert">
        <SearchEmptyIcon />
        <h2 className="mt-4 font-serif text-xl font-normal tracking-[-0.02em] text-ink">Search is unavailable</h2>
        <p className="mt-1.5 max-w-sm text-sm leading-6 text-ink/65">{error}</p>
      </div>
    );
  }
  if (!results.length) {
    return (
      <div className="flex min-h-full flex-col items-center justify-center px-6 py-12 text-center">
        {query ? <SearchEmptyIcon /> : <ArchiveHairline surface="white" className="w-56" />}
        <h2 className="mt-4 font-serif text-xl font-normal tracking-[-0.02em] text-ink">{query ? "No matching files" : "Search your archive"}</h2>
        <p className="mt-1.5 max-w-sm text-sm leading-6 text-ink/65">{query ? "Try another description or choose a different file type." : "Describe an image, document, recording, or words you remember."}</p>
        {!query && showExamples ? <div className="mt-6 max-w-xl" aria-label="Example searches">
          <p className="text-xs font-medium text-ink/55">Try searching for</p>
          <div className="mt-2.5 flex flex-wrap justify-center gap-2">
            {examples.map(({ text, kind }) => {
              const Icon = kindIcon[kind];
              return <button key={text} type="button" onClick={() => onExample(text)}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-rule-grey/45 bg-sand-light/75 px-3 text-sm text-ink transition-colors hover:border-brick/40 hover:bg-warm-sand focus-visible:outline-2 focus-visible:outline-brick">
                <Icon aria-hidden="true" className="size-3.5 text-brick" />
                {text}
              </button>;
            })}
          </div>
        </div> : null}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-[repeat(auto-fill,minmax(224px,1fr))] sm:gap-5 sm:p-6">
      {results.map((result, index) => {
        const Icon = kindIcon[result.kind];
        const selected = result.id === selectedId;
        return (
          <article key={result.id} className={`min-w-0 rounded-lg border p-2.5 transition-colors ${selected ? "border-brick/80 bg-warm-sand/55" : "border-rule-grey/30 bg-white hover:border-rule-grey/65 hover:bg-sand-light/35"}`}>
          <button
            type="button"
            aria-pressed={selected}
            aria-label={`${result.name}, ${result.folder}, DigUp ranking score ${result.score}`}
            title={`DigUp ranking score: ${result.score}`}
            onClick={() => onSelect(result)}
            onKeyDown={(event) => {
              if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
              const delta = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1
                : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
              if (!delta) return;
              event.preventDefault();
              const container = event.currentTarget.parentElement?.parentElement ?? event.currentTarget.parentElement;
              const buttons = Array.from(container?.querySelectorAll<HTMLButtonElement>("button[data-result]") ?? []);
              let next = Math.max(0, Math.min(results.length - 1, index + delta));
              if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                const current = event.currentTarget.getBoundingClientRect();
                const candidates = buttons.map((button, buttonIndex) => ({ index: buttonIndex, rect: button.getBoundingClientRect() }))
                  .filter(({ rect }) => delta > 0 ? rect.top > current.top : rect.top < current.top);
                const row = candidates.reduce<number | null>((nearest, { rect }) =>
                  nearest === null || (delta > 0 ? rect.top < nearest : rect.top > nearest) ? rect.top : nearest, null);
                const nearest = candidates.filter(({ rect }) => rect.top === row)
                  .sort((a, b) => Math.abs(a.rect.left - current.left) - Math.abs(b.rect.left - current.left))[0];
                next = nearest?.index ?? index;
              }
              onNavigate(results[next]);
              buttons[next]?.focus();
            }}
            data-result
            className={`group block w-full min-w-0 rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick ${selected ? "ring-1 ring-brick/30" : ""}`}
          >
            <div className="relative aspect-[4/3] overflow-hidden rounded-[5px] border border-rule-grey/20 bg-sand-light/75">
              <ResultThumbnail key={result.preview_url ?? ""} result={result} />
              {result.kind !== "image" && result.kind !== "screenshot" ? (
                <span className="absolute left-2 top-2 grid size-6 place-items-center rounded bg-ink/70 text-white">
                  <Icon aria-hidden="true" className="size-3.5" />
                </span>
              ) : null}
              {result.location ? <span className="absolute bottom-2 right-2 rounded bg-ink/70 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-white">{result.location}</span> : null}
            </div>
            <div className="min-w-0 px-0.5 pt-2.5 pb-0.5">
              <p title={result.name} className="truncate text-sm font-medium leading-5 text-ink">{result.name}</p>
              <p title={result.folder} className="mt-0.5 truncate text-xs leading-4 text-ink/60">{result.folder}</p>
            </div>
          </button>
          {result.people?.length ? <div className="mt-2 flex flex-wrap gap-1 px-0.5">
            {result.people.map((person) => <span key={person.id} className="inline-flex items-center gap-1.5 rounded-md border border-rule-grey/35 bg-sand-light/80 px-2 py-0.5 text-[11px] text-ink">
              <Link href={`/people/${encodeURIComponent(person.id)}`} className="font-medium transition-colors hover:text-brick focus-visible:outline-2 focus-visible:outline-brick">{person.name}</Link>
              {canRejectPersonMatch && onRejectPersonMatch ? <button type="button" aria-label={`Not this person: ${person.name}`}
                onClick={() => onRejectPersonMatch(result, person.id)} className="text-brick underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-brick">
                Not this person
              </button> : null}
            </span>)}
          </div> : null}
          {showVideoMomentAction && result.kind === "video" && result.frame_ms != null ? <button type="button"
            onClick={() => onNavigate(result)} className="mt-2 px-0.5 text-xs font-medium text-brick underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-brick">
            Open at this moment
          </button> : null}
          </article>
        );
      })}
    </div>
  );
}

function thumbnailPreviewUrl(url: string): string {
  if (!url.includes("/preview") && !url.includes("/frame")) return url;
  if (/[?&]pixels=/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}pixels=320`;
}

function ResultThumbnail({ result }: { result: ArchiveResult }) {
  const [failed, setFailed] = useState(false);
  const Icon = kindIcon[result.kind];
  if (result.preview_url && !failed) {
    return <Image
      src={thumbnailPreviewUrl(result.preview_url)}
      alt=""
      fill
      sizes="(max-width: 640px) 90vw, (max-width: 1280px) 35vw, 260px"
      unoptimized
      onError={() => setFailed(true)}
      className="object-cover"
    />;
  }
  return <div className="grid h-full place-items-center text-brick/70">
    <div className="flex flex-col items-center gap-2">
      <Icon aria-hidden="true" className="size-9" strokeWidth={1.3} />
      {failed ? <span role="status" className="text-xs text-ink/60">Preview unavailable</span> : null}
    </div>
  </div>;
}

function SearchEmptyIcon() {
  return <Search aria-hidden="true" className="size-8 text-brick/60" strokeWidth={1.4} />;
}
