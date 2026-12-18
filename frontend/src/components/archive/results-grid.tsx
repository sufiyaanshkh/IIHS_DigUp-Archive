"use client";

import dynamic from "next/dynamic";
import Image from "next/image";
import Link from "next/link";
import { AudioLines, Code2, FileText, Image as ImageIcon, Layers, ScanSearch, Search, Video } from "lucide-react";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import type { ArchiveResult } from "@/lib/archive-types";
import type { ResultStack } from "@/lib/file-stacks";

const ArchiveHairline = dynamic(
  () => import("@/components/ui/archive-hairline").then((mod) => mod.ArchiveHairline),
);

const VideoScrubThumb = dynamic(
  () => import("@/components/archive/video-scrub-thumb").then((mod) => mod.VideoScrubThumb),
);

export type ArchiveViewMode = "grid" | "masonry" | "ledger";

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
  viewMode?: ArchiveViewMode;
  selectedIds?: Set<string>;
  onToggleSelect?: (id: string) => void;
  onOpenLightbox?: (result: ArchiveResult) => void;
  onFindSimilar?: (result: ArchiveResult) => void;
  stackRelated?: boolean;
  groupStacks?: (results: ArchiveResult[]) => ResultStack<ArchiveResult>[];
  emptyStage?: ReactNode;
};

const RENDERED_EXTS = new Set(["jpg", "jpeg", "png", "webp", "gif", "avif", "heic"]);
const PLAYABLE_VIDEO_EXTS = new Set(["mp4", "webm", "m4v"]);
const RAW_EXTS = new Set(["cr2", "cr3", "nef", "arw", "dng", "raf", "orf", "rw2", "pef", "srw", "raw", "iiq", "3fr"]);
const SIDECAR_EXTS = new Set(["xmp", "xml", "thm", "aae", "srt", "vtt", "lrv", "md5", "sha256"]);

function extensionOf(name: string): string {
  const trimmed = name.trim();
  const dot = trimmed.lastIndexOf(".");
  return dot > 0 && dot < trimmed.length - 1 ? trimmed.slice(dot + 1).toLowerCase() : "";
}

function extensionBadgeLabel(name: string): string {
  const ext = extensionOf(name);
  return ext ? ext.toUpperCase() : "FILE";
}

function defaultGroupStacks(results: ArchiveResult[]): ResultStack<ArchiveResult>[] {
  if (!results.length) return [];
  const buckets = new Map<string, { stem: string; members: ArchiveResult[] }>();
  const keys: string[] = [];
  for (let i = 0; i < results.length; i += 1) {
    const item = results[i];
    const folder = (item.folder ?? "").replace(/\\/g, "/").replace(/\/+$/, "").trim().toLowerCase();
    const trimmed = item.name.trim();
    const dot = trimmed.lastIndexOf(".");
    const baseStem = dot > 0 && dot < trimmed.length - 1 ? trimmed.slice(0, dot) : trimmed;
    const ext = dot > 0 && dot < trimmed.length - 1 ? trimmed.slice(dot + 1).toLowerCase() : "";
    const key = ext ? `${folder}::${baseStem.toLowerCase()}` : `${folder}::__noext__:${i}:${item.id}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { stem: baseStem, members: [] };
      buckets.set(key, bucket);
      keys.push(key);
    }
    bucket.members.push(item);
  }
  const rank = (item: ArchiveResult): number => {
    const ext = extensionOf(item.name);
    let score = 28;
    if (RENDERED_EXTS.has(ext)) score = 40;
    else if (PLAYABLE_VIDEO_EXTS.has(ext)) score = 32;
    else if (RAW_EXTS.has(ext)) score = 15;
    else if (SIDECAR_EXTS.has(ext)) score = 5;
    return score + (item.preview_url ? 10 : 0);
  };
  return keys.map((key) => {
    const bucket = buckets.get(key)!;
    let primary = bucket.members[0];
    let best = rank(primary);
    for (let i = 1; i < bucket.members.length; i += 1) {
      const score = rank(bucket.members[i]);
      if (score > best) {
        primary = bucket.members[i];
        best = score;
      }
    }
    return { key, stem: bucket.stem, primary, members: bucket.members };
  });
}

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

const SKELETON_COUNT = 8;

function formatFrameIndex(index: number): string {
  return String(index + 1).padStart(2, "0");
}

function extractYearChip(folder: string | undefined, name: string | undefined): string | null {
  const fromFolder = folder ? /\b((?:19|20)\d{2})\b/.exec(folder) : null;
  if (fromFolder) return fromFolder[1];
  const fromName = name ? /\b((?:19|20)\d{2})\b/.exec(name) : null;
  return fromName ? fromName[1] : null;
}

function MediaChips({ kind, folder, title }: { kind: ArchiveResult["kind"]; folder: string; title: string }) {
  const year = extractYearChip(folder, title);
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1">
      <span className="rounded border border-rule-grey/40 bg-sand-light/70 px-1.5 py-0.5 text-[10px] capitalize text-ink/70">
        {kind}
      </span>
      {year ? (
        <span className="rounded border border-rule-grey/40 bg-warm-sand/65 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink/75">
          {year}
        </span>
      ) : null}
    </div>
  );
}

function handleResultKeyDown(
  event: KeyboardEvent<HTMLButtonElement>,
  results: ArchiveResult[],
  index: number,
  onNavigate: (result: ArchiveResult) => void,
  linearVertical = false,
) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
  const delta = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1
    : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
  if (!delta) return;
  event.preventDefault();
  const container = event.currentTarget.closest?.("[data-results-container]")
    ?? event.currentTarget.parentElement?.parentElement
    ?? event.currentTarget.parentElement;
  const buttons = Array.from(container?.querySelectorAll<HTMLButtonElement>("button[data-result]") ?? []);
  let next = Math.max(0, Math.min(results.length - 1, index + delta));
  if (!linearVertical && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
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
}

function SelectCheckbox({
  name,
  checked,
  onToggle,
  className = "",
}: {
  name: string;
  checked: boolean;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={`Select ${name}`}
      aria-pressed={checked}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className={`grid size-6 place-items-center rounded border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick ${
        checked
          ? "border-brick bg-brick text-white"
          : "border-rule-grey/65 bg-white/95 text-transparent hover:border-brick/70"
      } ${className}`}
    >
      <svg aria-hidden="true" viewBox="0 0 12 12" className="size-3" fill="none">
        <path
          d="M2.25 6.25L4.75 8.75L9.75 3.25"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

function ResultStackControls({
  stack,
  selectedId,
  onSelect,
}: {
  stack: ResultStack<ArchiveResult>;
  selectedId: string;
  onSelect: (result: ArchiveResult) => void;
}) {
  const [open, setOpen] = useState(false);
  if (stack.members.length <= 1) return null;
  return (
    <div className="mt-2 px-0.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((prev) => !prev);
        }}
        className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
          open
            ? "border-brick bg-brick text-white"
            : "border-brick/45 bg-warm-sand/85 text-brick hover:border-brick hover:bg-warm-sand"
        }`}
      >
        <Layers aria-hidden="true" className="size-3" />
        <span>Stack ({stack.members.length})</span>
      </button>
      {open ? (
        <div
          role="group"
          aria-label={`Stacked variants for ${stack.stem}`}
          className="mt-1.5 flex flex-wrap gap-1 rounded border border-rule-grey/40 bg-sand-light/75 p-1.5"
        >
          {stack.members.map((member) => {
            const isMemberSelected = member.id === selectedId;
            return (
              <button
                key={member.id}
                type="button"
                aria-pressed={isMemberSelected}
                title={member.name}
                onClick={(event) => {
                  event.stopPropagation();
                  onSelect(member);
                }}
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brick ${
                  isMemberSelected
                    ? "border-brick bg-brick text-white"
                    : "border-rule-grey/50 bg-white text-ink hover:border-brick/60 hover:text-brick"
                }`}
              >
                {extensionBadgeLabel(member.name)}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export function ResultsGrid({
  results,
  selectedId,
  onSelect,
  onNavigate,
  query,
  loading,
  error,
  showExamples,
  onExample,
  canRejectPersonMatch = false,
  onRejectPersonMatch,
  showVideoMomentAction = false,
  viewMode = "grid",
  selectedIds,
  onToggleSelect,
  onOpenLightbox,
  onFindSimilar,
  stackRelated = false,
  groupStacks,
  emptyStage,
}: Props) {
  if (loading && !results.length) {
    return (
      <div
        role="status"
        aria-label="Searching the archive"
        className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-[repeat(auto-fill,minmax(224px,1fr))] sm:gap-5 sm:p-6"
      >
        <span className="sr-only">Searching the archive…</span>
        {Array.from({ length: SKELETON_COUNT }, (_, idx) => (
          <div
            key={idx}
            aria-hidden="true"
            className="rounded-lg border border-rule-grey/30 bg-sand-light/70 p-2.5"
          >
            <div className="aspect-[4/3] animate-pulse rounded-[5px] bg-sand-deep/55 motion-reduce:animate-none" />
            <div className="mt-2.5 space-y-1.5 px-0.5 pb-0.5">
              <div className="h-3.5 w-3/4 animate-pulse rounded bg-sand-deep/65 motion-reduce:animate-none" />
              <div className="h-3 w-1/2 animate-pulse rounded bg-sand-deep/45 motion-reduce:animate-none" />
            </div>
          </div>
        ))}
      </div>
    );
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
        {!query && emptyStage ? (
          emptyStage
        ) : (
          <>
            {query ? <SearchEmptyIcon /> : <ArchiveHairline surface="white" className="w-56" />}
            <h2 className="mt-4 font-serif text-xl font-normal tracking-[-0.02em] text-ink">{query ? "No matching files" : "Search your archive"}</h2>
            <p className="mt-1.5 max-w-sm text-sm leading-6 text-ink/65">{query ? "Try another description or choose a different file type." : "Describe an image, document, recording, or words you remember."}</p>
          </>
        )}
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

  const stacks = stackRelated ? (groupStacks ?? defaultGroupStacks)(results) : null;
  const displayResults = stacks ? stacks.map((stack) => stack.primary) : results;

  if (viewMode === "masonry") {
    return (
      <div
        data-results-container
        data-view-mode="masonry"
        className="columns-1 gap-4 p-4 sm:columns-2 sm:p-6 xl:columns-3"
      >
        {displayResults.map((result, index) => {
          const stack = stacks?.[index];
          const Icon = kindIcon[result.kind];
          const selected = result.id === selectedId || Boolean(stack?.members.some((member) => member.id === selectedId));
          const checked = Boolean(selectedIds?.has(result.id));
          return (
            <article
              key={stack ? stack.key : result.id}
              style={{ animationDelay: `${Math.min(index, 12) * 24}ms` }}
              className={`iihs-card iihs-panel-enter relative mb-4 break-inside-avoid rounded-lg border p-2.5 ${
                selected || checked
                  ? "border-brick/80 bg-warm-sand/55"
                  : "border-rule-grey/35 bg-white hover:bg-sand-light/35"
              }`}
            >
              <button
                type="button"
                aria-pressed={selected}
                aria-label={`${result.name}, ${result.folder}, DigUp ranking score ${result.score}`}
                title={`DigUp ranking score: ${result.score}`}
                onClick={() => onSelect(result)}
                onDoubleClick={onOpenLightbox ? () => onOpenLightbox(result) : undefined}
                onKeyDown={(event) => handleResultKeyDown(event, displayResults, index, onNavigate)}
                data-result
                className={`group block w-full min-w-0 rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick ${selected ? "ring-1 ring-brick/30" : ""}`}
              >
                <div className="relative overflow-hidden rounded-[5px] border border-rule-grey/20 bg-sand-light/75">
                  <ResultThumbnail key={result.preview_url ?? ""} result={result} natural />
                  {result.kind !== "image" && result.kind !== "screenshot" ? (
                    <span className="absolute left-2 top-2 grid size-6 place-items-center rounded bg-ink/70 text-white">
                      <Icon aria-hidden="true" className="size-3.5" />
                    </span>
                  ) : null}
                  {result.location ? (
                    <span className="absolute bottom-2 right-2 rounded bg-ink/70 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-white">
                      {result.location}
                    </span>
                  ) : null}
                </div>
                <div className="min-w-0 px-0.5 pb-0.5 pt-2.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <p title={result.name} className="truncate text-sm font-medium leading-5 text-ink">{result.name}</p>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink/45">
                      {formatFrameIndex(index)}
                    </span>
                  </div>
                  <p title={result.folder} className="mt-0.5 truncate text-xs leading-4 text-ink/60">{result.folder}</p>
                  <MediaChips kind={result.kind} folder={result.folder} title={result.name} />
                </div>
              </button>
              {stack && stack.members.length > 1 ? (
                <ResultStackControls stack={stack} selectedId={selectedId} onSelect={onSelect} />
              ) : null}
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
              {onFindSimilar ? (
                <div className="mt-1.5 px-0.5">
                  <button
                    type="button"
                    aria-label={`Find similar to ${result.name}`}
                    onClick={() => onFindSimilar(result)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-ink/65 transition-colors hover:bg-warm-sand hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
                  >
                    <ScanSearch aria-hidden="true" className="size-3" strokeWidth={1.75} />
                    <span>Find similar</span>
                  </button>
                </div>
              ) : null}
              {onToggleSelect ? (
                <SelectCheckbox
                  name={result.name}
                  checked={checked}
                  onToggle={() => onToggleSelect(result.id)}
                  className="absolute right-4 top-4 z-10"
                />
              ) : null}
            </article>
          );
        })}
      </div>
    );
  }

  if (viewMode === "ledger") {
    return (
      <div data-results-container data-view-mode="ledger" className="overflow-x-auto p-4 sm:p-6">
        <table className="w-full min-w-[640px] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-rule-grey/60 text-[11px] font-semibold text-ink/60">
              {onToggleSelect ? <th scope="col" className="w-9 py-2 pr-2 font-medium"><span className="sr-only">Select</span></th> : null}
              <th scope="col" className="w-10 py-2 pr-2 font-mono font-medium">#</th>
              <th scope="col" className="w-14 py-2 pr-3 font-medium">Preview</th>
              <th scope="col" className="py-2 pr-4 font-medium">Title</th>
              <th scope="col" className="w-24 py-2 pr-4 font-medium">Kind</th>
              <th scope="col" className="py-2 pr-4 font-medium">Folder / Location</th>
              <th scope="col" className="w-40 py-2 text-right font-medium">Score / Reason</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-rule-grey/30">
            {displayResults.map((result, index) => {
              const stack = stacks?.[index];
              const selected = result.id === selectedId || Boolean(stack?.members.some((member) => member.id === selectedId));
              const checked = Boolean(selectedIds?.has(result.id));
              return (
                <tr
                  key={stack ? stack.key : result.id}
                  className={`transition-colors ${
                    selected || checked
                      ? "bg-warm-sand/55"
                      : "bg-white hover:bg-sand-light/45"
                  }`}
                >
                  {onToggleSelect ? (
                    <td className="py-2 pr-2 align-middle">
                      <SelectCheckbox
                        name={result.name}
                        checked={checked}
                        onToggle={() => onToggleSelect(result.id)}
                      />
                    </td>
                  ) : null}
                  <td className="py-2 pr-2 align-middle font-mono text-[11px] tabular-nums text-ink/45">
                    {formatFrameIndex(index)}
                  </td>
                  <td className="py-2 pr-3 align-middle">
                    <div className="relative h-[30px] w-[40px] overflow-hidden rounded border border-rule-grey/35 bg-sand-light/75">
                      <ResultThumbnail key={result.preview_url ?? ""} result={result} compact />
                    </div>
                  </td>
                  <td className="max-w-[260px] py-2 pr-4 align-middle">
                    <button
                      type="button"
                      aria-pressed={selected}
                      aria-label={`${result.name}, ${result.folder}, DigUp ranking score ${result.score}`}
                      title={`DigUp ranking score: ${result.score}`}
                      onClick={() => onSelect(result)}
                      onDoubleClick={onOpenLightbox ? () => onOpenLightbox(result) : undefined}
                      onKeyDown={(event) => handleResultKeyDown(event, displayResults, index, onNavigate, true)}
                      data-result
                      className="block w-full truncate text-left font-medium text-ink transition-colors hover:text-brick focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
                    >
                      {result.name}
                    </button>
                    {stack && stack.members.length > 1 ? (
                      <ResultStackControls stack={stack} selectedId={selectedId} onSelect={onSelect} />
                    ) : null}
                    {result.people?.length ? (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {result.people.map((person) => (
                          <span key={person.id} className="inline-flex items-center gap-1 rounded border border-rule-grey/35 bg-sand-light/80 px-1.5 py-0.5 text-[10px] text-ink">
                            <Link href={`/people/${encodeURIComponent(person.id)}`} className="font-medium hover:text-brick">
                              {person.name}
                            </Link>
                            {canRejectPersonMatch && onRejectPersonMatch ? (
                              <button
                                type="button"
                                aria-label={`Not this person: ${person.name}`}
                                onClick={() => onRejectPersonMatch(result, person.id)}
                                className="text-brick hover:underline"
                              >
                                Not this person
                              </button>
                            ) : null}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </td>
                  <td className="py-2 pr-4 align-middle font-mono text-xs capitalize text-ink/70">
                    {result.kind}
                  </td>
                  <td className="max-w-[220px] py-2 pr-4 align-middle">
                    <p title={result.folder} className="truncate text-xs text-ink/75">{result.folder}</p>
                    {result.location ? (
                      <p className="font-mono text-[10px] tabular-nums text-ink/50">{result.location}</p>
                    ) : null}
                  </td>
                  <td className="py-2 text-right align-middle">
                    <p className="font-mono text-xs tabular-nums text-ink">{result.score.toFixed(2)}</p>
                    {result.reason ? (
                      <p title={result.reason} className="truncate text-[11px] text-ink/55">{result.reason}</p>
                    ) : null}
                    {onFindSimilar ? (
                      <button
                        type="button"
                        aria-label={`Find similar to ${result.name}`}
                        onClick={() => onFindSimilar(result)}
                        className="mt-1 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-ink/65 transition-colors hover:bg-warm-sand hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
                      >
                        <ScanSearch aria-hidden="true" className="size-3" strokeWidth={1.75} />
                        <span>Find similar</span>
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div
      data-results-container
      data-view-mode="grid"
      className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-[repeat(auto-fill,minmax(224px,1fr))] sm:gap-5 sm:p-6"
    >
      {displayResults.map((result, index) => {
        const stack = stacks?.[index];
        const Icon = kindIcon[result.kind];
        const selected = result.id === selectedId || Boolean(stack?.members.some((member) => member.id === selectedId));
        const checked = Boolean(selectedIds?.has(result.id));
        return (
          <article
            key={stack ? stack.key : result.id}
            style={{ animationDelay: `${Math.min(index, 12) * 24}ms` }}
            className={`iihs-card iihs-panel-enter relative min-w-0 rounded-lg border p-2.5 ${selected || checked ? "border-brick/80 bg-warm-sand/55" : "border-rule-grey/35 bg-white hover:bg-sand-light/35"}`}
          >
          <button
            type="button"
            aria-pressed={selected}
            aria-label={`${result.name}, ${result.folder}, DigUp ranking score ${result.score}`}
            title={`DigUp ranking score: ${result.score}`}
            onClick={() => onSelect(result)}
            onDoubleClick={onOpenLightbox ? () => onOpenLightbox(result) : undefined}
            onKeyDown={(event) => handleResultKeyDown(event, displayResults, index, onNavigate)}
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
              <div className="flex items-baseline justify-between gap-2">
                <p title={result.name} className="truncate text-sm font-medium leading-5 text-ink">{result.name}</p>
                <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink/45">
                  {formatFrameIndex(index)}
                </span>
              </div>
              <p title={result.folder} className="mt-0.5 truncate text-xs leading-4 text-ink/60">{result.folder}</p>
              <MediaChips kind={result.kind} folder={result.folder} title={result.name} />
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
          {stack && stack.members.length > 1 ? (
            <ResultStackControls stack={stack} selectedId={selectedId} onSelect={onSelect} />
          ) : null}
          {showVideoMomentAction && result.kind === "video" && result.frame_ms != null ? <button type="button"
            onClick={() => onNavigate(result)} className="mt-2 px-0.5 text-xs font-medium text-brick underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-brick">
            Open at this moment
          </button> : null}
          {onFindSimilar ? (
            <div className="mt-1.5 px-0.5">
              <button
                type="button"
                aria-label={`Find similar to ${result.name}`}
                onClick={() => onFindSimilar(result)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-ink/65 transition-colors hover:bg-warm-sand hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
              >
                <ScanSearch aria-hidden="true" className="size-3" strokeWidth={1.75} />
                <span>Find similar</span>
              </button>
            </div>
          ) : null}
          {onToggleSelect ? (
            <SelectCheckbox
              name={result.name}
              checked={checked}
              onToggle={() => onToggleSelect(result.id)}
              className="absolute right-4 top-4 z-10"
            />
          ) : null}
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

function ResultThumbnail({
  result,
  natural = false,
  compact = false,
}: {
  result: ArchiveResult;
  natural?: boolean;
  compact?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const Icon = kindIcon[result.kind];
  if (result.preview_url && !failed) {
    const src = thumbnailPreviewUrl(result.preview_url);
    const staticThumb = natural ? (
      <Image
        src={src}
        alt=""
        width={640}
        height={480}
        sizes="(max-width: 640px) 90vw, (max-width: 1280px) 45vw, 32vw"
        unoptimized
        onError={() => setFailed(true)}
        className="block h-auto w-full object-cover"
      />
    ) : (
      <Image
        src={src}
        alt=""
        fill
        sizes={compact ? "40px" : "(max-width: 640px) 90vw, (max-width: 1280px) 35vw, 260px"}
        unoptimized
        onError={() => setFailed(true)}
        className="object-cover"
      />
    );

    if (result.kind === "video" && !compact) {
      return (
        <VideoScrubThumb
          resultId={result.id}
          fallbackSrc={src}
          alt={result.name}
          className={natural ? "block w-full" : "h-full w-full"}
          onFallbackError={() => setFailed(true)}
        >
          {staticThumb}
        </VideoScrubThumb>
      );
    }

    return staticThumb;
  }
  return <div className={`grid place-items-center text-brick/70 ${natural ? "aspect-[4/3] w-full" : "h-full"}`}>
    <div className="flex flex-col items-center gap-2">
      <Icon aria-hidden="true" className={compact ? "size-4" : "size-9"} strokeWidth={1.3} />
      {failed && !compact ? <span role="status" className="text-xs text-ink/60">Preview unavailable</span> : null}
    </div>
  </div>;
}

function SearchEmptyIcon() {
  return <Search aria-hidden="true" className="size-8 text-brick/60" strokeWidth={1.4} />;
}
