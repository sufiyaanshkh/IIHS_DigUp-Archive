"use client";

import Image from "next/image";
import { useQuery } from "@tanstack/react-query";
import {
  AudioLines,
  ChevronLeft,
  ChevronRight,
  Code2,
  Download,
  FileText,
  Image as ImageIcon,
  Info,
  ScanFace,
  ScanSearch,
  Video,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { archiveApi } from "@/lib/archive-api";
import {
  formatBytes,
  type ImageMetadata,
  type ResultKind,
  type SearchHit,
} from "@/lib/archive-types";

export type SearchResult = SearchHit;

const photographyFields: Array<{
  id: keyof ImageMetadata;
  label: string;
  mono?: boolean;
}> = [
  { id: "camera", label: "Camera" },
  { id: "lens", label: "Lens" },
  { id: "aperture", label: "Aperture", mono: true },
  { id: "shutter_speed", label: "Shutter speed", mono: true },
  { id: "iso", label: "ISO", mono: true },
  { id: "white_balance", label: "White balance" },
  { id: "exposure_compensation", label: "Exposure comp.", mono: true },
  { id: "location", label: "Location" },
  { id: "capture_time", label: "Capture time", mono: true },
];

function KindIcon({ kind, className }: { kind: ResultKind; className?: string }) {
  switch (kind) {
    case "video":
      return <Video aria-hidden="true" className={className} strokeWidth={1.5} />;
    case "audio":
      return <AudioLines aria-hidden="true" className={className} strokeWidth={1.5} />;
    case "image":
    case "screenshot":
      return <ImageIcon aria-hidden="true" className={className} strokeWidth={1.5} />;
    case "code":
      return <Code2 aria-hidden="true" className={className} strokeWidth={1.5} />;
    default:
      return <FileText aria-hidden="true" className={className} strokeWidth={1.5} />;
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

export function MediaLightbox({
  results,
  activeIndex,
  onChangeIndex,
  onClose,
  onFindSimilar,
  facesEnabled = false,
}: {
  results: SearchResult[];
  activeIndex: number;
  onChangeIndex: (index: number) => void;
  onClose: () => void;
  onFindSimilar?: (result: SearchResult) => void;
  facesEnabled?: boolean;
}) {
  const [zoomedId, setZoomedId] = useState<string | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [facesOpen, setFacesOpen] = useState(false);
  const [previewErrorId, setPreviewErrorId] = useState<string | null>(null);
  const [playbackErrorId, setPlaybackErrorId] = useState<string | null>(null);
  const [mediaSize, setMediaSize] = useState<{ id: string; w: number; h: number } | null>(null);
  const activeThumbRef = useRef<HTMLButtonElement>(null);

  const count = results.length;
  const safeIndex = count > 0 ? Math.max(0, Math.min(count - 1, activeIndex)) : 0;
  const result = count > 0 ? results[safeIndex] : null;

  const isImage = result ? result.kind === "image" || result.kind === "screenshot" : false;
  const isPhotography = result
    ? result.kind === "image" || result.kind === "screenshot" || result.kind === "video"
    : false;
  const canToggleFaces = Boolean(result && facesEnabled && result.kind === "image");
  const zoomed = Boolean(result && isImage && zoomedId === result.id);
  const previewError = Boolean(result && previewErrorId === result.id);
  const playbackError = Boolean(result && playbackErrorId === result.id);
  const activeMediaSize = result && mediaSize?.id === result.id ? mediaSize : null;

  const metadataQuery = useQuery({
    queryKey: ["media-metadata", result?.id ?? ""],
    queryFn: () => archiveApi.mediaMetadata(result!.id),
    enabled: Boolean(result && infoOpen),
  });

  const imageMetadataQuery = useQuery({
    queryKey: ["image-metadata", result?.id ?? ""],
    queryFn: () => archiveApi.imageMetadata(result!.id),
    enabled: Boolean(result && infoOpen && isPhotography),
  });

  const facesQuery = useQuery({
    queryKey: ["media-faces", result?.id ?? ""],
    queryFn: () => archiveApi.mediaFaces(result!.id),
    enabled: Boolean(result && canToggleFaces && facesOpen),
  });

  useEffect(() => {
    if (!result) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "ArrowLeft") {
        if (safeIndex > 0) {
          event.preventDefault();
          onChangeIndex(safeIndex - 1);
        }
      } else if (event.key === "ArrowRight") {
        if (safeIndex < count - 1) {
          event.preventDefault();
          onChangeIndex(safeIndex + 1);
        }
      } else if (event.key === "i" || event.key === "I") {
        event.preventDefault();
        setInfoOpen((open) => !open);
      } else if ((event.key === "f" || event.key === "F") && canToggleFaces) {
        event.preventDefault();
        setFacesOpen((open) => !open);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [result, safeIndex, count, canToggleFaces, onChangeIndex, onClose]);

  useEffect(() => {
    activeThumbRef.current?.scrollIntoView({
      block: "nearest",
      inline: "center",
    });
  }, [safeIndex]);

  if (!result) return null;

  const downloadHref = `/api/media/${encodeURIComponent(result.id)}/download`;
  const imageFaces = (facesQuery.data?.faces ?? []).filter((face) => face.frame_ms == null);
  const modifiedLabel = result.modified
    ? new Date(result.modified * 1000).toLocaleString()
    : "Not available";
  const fileSize = metadataQuery.data?.current_size ?? result.size;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Lightbox viewer: ${result.name}`}
      className="fixed inset-0 z-50 flex flex-col bg-ink/95 text-white"
    >
      {/* Top bar */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-white/15 bg-ink px-4 sm:px-6">
        <div className="flex min-w-0 items-baseline gap-3">
          <h2 className="truncate font-serif text-base font-normal tracking-[-0.01em] text-white sm:text-lg">
            {result.name}
          </h2>
          <span className="shrink-0 font-mono text-xs tabular-nums text-white/65">
            {safeIndex + 1} / {count}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {isImage ? (
            <button
              type="button"
              aria-pressed={zoomed}
              onClick={() => setZoomedId(zoomed ? null : result.id)}
              className={`inline-flex h-8 items-center gap-1.5 rounded border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick ${
                zoomed
                  ? "border-brick bg-brick text-white"
                  : "border-white/20 bg-white/5 text-white/90 hover:border-white/40 hover:bg-white/10"
              }`}
            >
              {zoomed ? (
                <ZoomOut aria-hidden="true" className="size-3.5" />
              ) : (
                <ZoomIn aria-hidden="true" className="size-3.5" />
              )}
              <span className="font-mono tabular-nums">{zoomed ? "2x" : "1x"}</span>
            </button>
          ) : null}

          {canToggleFaces ? (
            <button
              type="button"
              aria-pressed={facesOpen}
              onClick={() => setFacesOpen((open) => !open)}
              className={`inline-flex h-8 items-center gap-1.5 rounded border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick ${
                facesOpen
                  ? "border-brick bg-brick text-white"
                  : "border-white/20 bg-white/5 text-white/90 hover:border-white/40 hover:bg-white/10"
              }`}
            >
              <ScanFace aria-hidden="true" className="size-3.5" />
              <span className="hidden sm:inline">Faces</span>
              <kbd className="hidden rounded border border-white/20 px-1 font-mono text-[10px] text-white/70 sm:inline">
                F
              </kbd>
            </button>
          ) : null}

          <button
            type="button"
            aria-pressed={infoOpen}
            onClick={() => setInfoOpen((open) => !open)}
            className={`inline-flex h-8 items-center gap-1.5 rounded border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick ${
              infoOpen
                ? "border-brick bg-brick text-white"
                : "border-white/20 bg-white/5 text-white/90 hover:border-white/40 hover:bg-white/10"
            }`}
          >
            <Info aria-hidden="true" className="size-3.5" />
            <span className="hidden sm:inline">Info</span>
            <kbd className="hidden rounded border border-white/20 px-1 font-mono text-[10px] text-white/70 sm:inline">
              I
            </kbd>
          </button>

          {onFindSimilar ? (
            <button
              type="button"
              aria-label={`Find similar to ${result.name}`}
              onClick={() => onFindSimilar(result)}
              className="inline-flex h-8 items-center gap-1.5 rounded border border-white/20 bg-white/5 px-2.5 text-xs font-medium text-white/90 transition-colors hover:border-white/40 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
            >
              <ScanSearch aria-hidden="true" className="size-3.5" />
              <span className="hidden sm:inline">Find similar</span>
            </button>
          ) : null}

          <a
            href={downloadHref}
            download={result.name}
            className="inline-flex h-8 items-center gap-1.5 rounded border border-white/20 bg-white/5 px-2.5 text-xs font-medium text-white/90 transition-colors hover:border-white/40 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
          >
            <Download aria-hidden="true" className="size-3.5" />
            <span className="hidden sm:inline">Download</span>
          </a>

          <button
            type="button"
            aria-label="Close lightbox"
            onClick={onClose}
            className="inline-flex h-8 items-center gap-1 rounded border border-white/20 bg-white/5 px-2.5 text-xs font-medium text-white/90 transition-colors hover:border-white/40 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
          >
            <X aria-hidden="true" className="size-4" />
            <kbd className="hidden font-mono text-[10px] text-white/70 sm:inline">Esc</kbd>
          </button>
        </div>
      </header>

      {/* Center stage + optional Info drawer */}
      <div className="flex min-h-0 flex-1">
        <div className="relative flex min-w-0 flex-1 items-center justify-center overflow-hidden p-4 sm:p-8">
          {safeIndex > 0 ? (
            <button
              type="button"
              aria-label="Previous item"
              onClick={() => onChangeIndex(safeIndex - 1)}
              className="absolute left-3 top-1/2 z-20 flex size-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/20 bg-ink/80 text-white/90 transition-colors hover:border-white/45 hover:bg-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick sm:left-5"
            >
              <ChevronLeft aria-hidden="true" className="size-5" />
            </button>
          ) : null}

          {safeIndex < count - 1 ? (
            <button
              type="button"
              aria-label="Next item"
              onClick={() => onChangeIndex(safeIndex + 1)}
              className="absolute right-3 top-1/2 z-20 flex size-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/20 bg-ink/80 text-white/90 transition-colors hover:border-white/45 hover:bg-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick sm:right-5"
            >
              <ChevronRight aria-hidden="true" className="size-5" />
            </button>
          ) : null}

          {result.kind === "video" ? (
            playbackError ? (
              <div className="flex flex-col items-center gap-3 rounded-lg border border-white/15 bg-white/5 px-6 py-8 text-center">
                <Video aria-hidden="true" className="size-10 text-warm-sand/80" strokeWidth={1.25} />
                <p className="text-sm text-white/85">Playback is unavailable in this browser.</p>
                <a
                  href={downloadHref}
                  download={result.name}
                  className="inline-flex h-9 items-center gap-1.5 rounded border border-brick bg-brick px-3 text-xs font-medium text-white transition-colors hover:bg-brick/90"
                >
                  <Download aria-hidden="true" className="size-3.5" />
                  Download original
                </a>
              </div>
            ) : (
              <video
                key={result.id}
                controls
                preload="metadata"
                aria-label={`Play ${result.name}`}
                src={archiveApi.mediaStreamUrl(result.id)}
                onError={() => setPlaybackErrorId(result.id)}
                className="max-h-full max-w-full rounded border border-white/15 bg-black object-contain"
              />
            )
          ) : result.kind === "audio" ? (
            <div className="flex w-full max-w-lg flex-col items-center gap-4 rounded-lg border border-white/15 bg-white/5 px-6 py-8 text-center">
              <div className="grid size-14 place-items-center rounded-full border border-white/20 bg-white/10 text-warm-sand">
                <AudioLines aria-hidden="true" className="size-7" strokeWidth={1.5} />
              </div>
              <div className="min-w-0 max-w-full">
                <p className="truncate font-serif text-lg text-white">{result.name}</p>
                <p className="mt-1 truncate text-xs text-white/60">{result.folder}</p>
              </div>
              {playbackError ? (
                <p role="alert" className="text-xs text-warm-sand">
                  Playback is unavailable in this browser. Use Download to open the original file.
                </p>
              ) : (
                <audio
                  key={result.id}
                  controls
                  preload="metadata"
                  aria-label={`Play ${result.name}`}
                  src={archiveApi.mediaStreamUrl(result.id)}
                  onError={() => setPlaybackErrorId(result.id)}
                  className="w-full"
                />
              )}
            </div>
          ) : result.preview_url && !previewError ? (
            <div
              className={
                zoomed
                  ? "h-full w-full overflow-auto"
                  : "relative flex h-full w-full items-center justify-center"
              }
            >
              <div
                onClick={isImage ? () => setZoomedId(zoomed ? null : result.id) : undefined}
                role={isImage ? "button" : undefined}
                tabIndex={isImage ? 0 : undefined}
                aria-label={isImage ? (zoomed ? "Zoom out to 1x" : "Zoom in to 2x") : undefined}
                onKeyDown={
                  isImage
                    ? (event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setZoomedId(zoomed ? null : result.id);
                        }
                      }
                    : undefined
                }
                className={`relative ${
                  zoomed
                    ? "h-[200%] w-[200%] cursor-zoom-out"
                    : `h-full w-full ${isImage ? "cursor-zoom-in" : ""}`
                }`}
              >
                <Image
                  key={result.preview_url}
                  src={result.preview_url}
                  alt={result.name}
                  fill
                  sizes={zoomed ? "200vw" : "92vw"}
                  unoptimized
                  onLoad={(event) => {
                    const img = event.currentTarget;
                    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                      setMediaSize({
                        id: result.id,
                        w: img.naturalWidth,
                        h: img.naturalHeight,
                      });
                    }
                  }}
                  onError={() => setPreviewErrorId(result.id)}
                  className="select-none object-contain"
                />
                {canToggleFaces && facesOpen && imageFaces.length > 0 ? (() => {
                  const vw = activeMediaSize?.w ?? 1;
                  const vh = activeMediaSize?.h ?? 1;
                  const strokeW = activeMediaSize
                    ? Math.max(2, Math.min(vw, vh) * 0.005)
                    : 0.004;
                  const fontSize = activeMediaSize
                    ? Math.max(12, Math.min(vw, vh) * 0.028)
                    : 0.02;
                  const labelStroke = strokeW * 0.4;
                  const labelPad = fontSize * 0.35;
                  return (
                    <svg
                      aria-label="Recognized face locations"
                      className="pointer-events-none absolute inset-0 size-full"
                      viewBox={`0 0 ${vw} ${vh}`}
                      preserveAspectRatio="xMidYMid meet"
                    >
                      {imageFaces.map((face, index) => {
                        const [bx, by, bw, bh] = face.bbox;
                        const x = bx * vw;
                        const y = by * vh;
                        const width = bw * vw;
                        const height = bh * vh;
                        return (
                          <g key={`${face.person_id}-${index}`}>
                            <rect
                              x={x}
                              y={y}
                              width={width}
                              height={height}
                              fill="none"
                              stroke="#8c2914"
                              strokeWidth={strokeW}
                              rx={strokeW}
                            />
                            <text
                              x={x}
                              y={Math.max(fontSize + labelPad, y - labelPad)}
                              fill="#ffffff"
                              stroke="#222222"
                              strokeWidth={labelStroke}
                              paintOrder="stroke"
                              fontSize={fontSize}
                              fontWeight="600"
                            >
                              {face.name}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  );
                })() : null}
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 rounded-lg border border-white/15 bg-white/5 px-8 py-10 text-center">
              <KindIcon kind={result.kind} className="size-12 text-warm-sand/80" />
              <p className="font-serif text-base text-white">{result.name}</p>
              <p className="text-xs text-white/60">Preview unavailable for this file.</p>
            </div>
          )}

          {canToggleFaces && facesOpen ? (
            <div className="pointer-events-none absolute bottom-3 left-1/2 z-20 -translate-x-1/2 rounded border border-white/20 bg-ink/85 px-3 py-1 text-xs text-white/90">
              {facesQuery.isPending
                ? "Loading face overlay…"
                : facesQuery.isError
                  ? "Face overlay unavailable"
                  : imageFaces.length > 0
                    ? `${imageFaces.length} ${imageFaces.length === 1 ? "face" : "faces"} detected`
                    : "No recognized faces in this image"}
            </div>
          ) : null}
        </div>

        {/* Collapsible right EXIF/Info drawer */}
        {infoOpen ? (
          <aside
            aria-label="Item information and EXIF metadata"
            className="flex w-80 shrink-0 flex-col overflow-y-auto border-l border-rule-grey/60 bg-white text-ink sm:w-96"
          >
            <div className="flex items-center justify-between border-b border-rule-grey/45 bg-sand-light px-4 py-3">
              <h3 className="font-serif text-base font-normal text-ink">Item information</h3>
              <button
                type="button"
                aria-label="Close info panel"
                onClick={() => setInfoOpen(false)}
                className="inline-flex size-7 items-center justify-center rounded border border-transparent text-ink/65 transition-colors hover:border-rule-grey/50 hover:bg-warm-sand hover:text-ink"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            </div>

            <div className="flex flex-col gap-5 p-4">
              <section aria-label="File information">
                <h4 className="text-xs font-semibold text-brick">File information</h4>
                <dl className="mt-2 divide-y divide-rule-grey/30 border-y border-rule-grey/35 text-xs">
                  {(
                    [
                      ["Filename", result.name || "Not available", false],
                      ["Folder", result.folder || "Not available", false],
                      ["Kind", result.kind || "Not available", false],
                      [
                        "Size",
                        metadataQuery.isPending
                          ? "Loading…"
                          : fileSize > 0
                            ? formatBytes(fileSize)
                            : "Not available",
                        true,
                      ],
                      [
                        "Dimensions",
                        isPhotography
                          ? imageMetadataQuery.isPending
                            ? "Loading…"
                            : imageMetadataQuery.data?.dimensions || "Not available"
                          : "Not applicable",
                        true,
                      ],
                      ["Modified", modifiedLabel, true],
                      [
                        "Source path",
                        metadataQuery.isPending
                          ? "Loading…"
                          : metadataQuery.data?.source_relative_path || "Not available",
                        false,
                      ],
                    ] as const
                  ).map(([label, value, mono]) => (
                    <div
                      key={label}
                      className="grid grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] gap-3 py-2 leading-5"
                    >
                      <dt className="text-ink/60">{label}</dt>
                      <dd
                        className={`break-words text-right font-medium text-ink ${
                          mono ? "font-mono tabular-nums" : ""
                        }`}
                      >
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
                {metadataQuery.isError ? (
                  <p role="alert" className="mt-2 text-xs text-brick">
                    {metadataQuery.error instanceof Error
                      ? metadataQuery.error.message
                      : "Could not load file metadata."}
                  </p>
                ) : null}
              </section>

              {isPhotography ? (
                <section aria-label="Photography details">
                  <h4 className="text-xs font-semibold text-brick">Photography details</h4>
                  {imageMetadataQuery.isPending ? (
                    <p role="status" className="mt-2 text-xs text-ink/60">
                      Reading embedded EXIF metadata…
                    </p>
                  ) : imageMetadataQuery.isError ? (
                    <p role="alert" className="mt-2 text-xs text-brick">
                      {imageMetadataQuery.error instanceof Error
                        ? imageMetadataQuery.error.message
                        : "Could not load photography metadata."}
                    </p>
                  ) : (
                    <dl className="mt-2 divide-y divide-rule-grey/30 border-y border-rule-grey/35 text-xs">
                      {photographyFields.map((field) => (
                        <div
                          key={field.id}
                          className="grid grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] gap-3 py-2 leading-5"
                        >
                          <dt className="text-ink/60">{field.label}</dt>
                          <dd
                            className={`break-words text-right font-medium text-ink ${
                              field.mono ? "font-mono tabular-nums" : ""
                            }`}
                          >
                            {imageMetadataQuery.data?.[field.id] || "Not available"}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </section>
              ) : null}

              {canToggleFaces && facesOpen && imageFaces.length > 0 ? (
                <section aria-label="Recognized people">
                  <h4 className="text-xs font-semibold text-brick">Recognized people</h4>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {imageFaces.map((face, index) => (
                      <span
                        key={`${face.person_id}-${index}`}
                        className="inline-flex items-center gap-1.5 rounded border border-rule-grey/45 bg-sand-light px-2 py-0.5 text-xs text-ink"
                      >
                        <span className="font-medium">{face.name}</span>
                        {face.confidence != null ? (
                          <span className="font-mono text-[11px] tabular-nums text-brick">
                            {Math.round(face.confidence)}%
                          </span>
                        ) : null}
                      </span>
                    ))}
                  </div>
                </section>
              ) : null}
            </div>
          </aside>
        ) : null}
      </div>

      {/* Bottom thumbnail filmstrip */}
      {count > 1 ? (
        <nav
          aria-label="Lightbox filmstrip"
          className="shrink-0 border-t border-white/15 bg-ink px-4 py-2.5"
        >
          <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
            {results.map((item, index) => {
              const active = index === safeIndex;
              return (
                <button
                  key={item.id}
                  ref={active ? activeThumbRef : undefined}
                  type="button"
                  aria-label={`View ${item.name} (${index + 1} of ${count})`}
                  aria-current={active ? "true" : undefined}
                  onClick={() => onChangeIndex(index)}
                  className={`relative h-12 w-16 shrink-0 overflow-hidden rounded border bg-white/10 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick ${
                    active
                      ? "border-brick ring-2 ring-brick"
                      : "border-white/20 opacity-70 hover:border-white/50 hover:opacity-100"
                  }`}
                >
                  {item.preview_url ? (
                    <Image
                      src={item.preview_url}
                      alt=""
                      fill
                      sizes="64px"
                      unoptimized
                      className="object-cover"
                    />
                  ) : (
                    <span className="grid size-full place-items-center text-warm-sand/80">
                      <KindIcon kind={item.kind} className="size-4" />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>
      ) : null}
    </div>
  );
}
