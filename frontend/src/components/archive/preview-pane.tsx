import Image from "next/image";
import { AudioLines, FileText, Image as ImageIcon, ScanSearch, Video } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { formatBytes, type ArchiveResult, type FaceOverlayItem, type ImageMetadata, type MediaMetadata } from "@/lib/archive-types";
import { archiveApi, ArchiveApiError } from "@/lib/archive-api";
import { Button } from "@/components/ui/button";

type Props = {
  result: ArchiveResult;
  metadata?: MediaMetadata;
  metadataLoading: boolean;
  metadataError: string | null;
  imageMetadata?: ImageMetadata;
  imageMetadataLoading: boolean;
  imageMetadataError: string | null;
  faces?: FaceOverlayItem[];
  faceOverlayEnabled?: boolean;
  faceOverlayLoading?: boolean;
  faceOverlayError?: string | null;
  onOpenLightbox?: () => void;
  onFindSimilar?: (result: ArchiveResult) => void;
  onClose?: () => void;
};

const photographyFields: Array<{ id: keyof ImageMetadata; label: string }> = [
  { id: "camera", label: "Camera make and model" },
  { id: "lens", label: "Lens" },
  { id: "aperture", label: "Aperture" },
  { id: "iso", label: "ISO" },
  { id: "shutter_speed", label: "Shutter speed" },
  { id: "white_balance", label: "White balance" },
  { id: "exposure_compensation", label: "Exposure compensation" },
  { id: "location", label: "Location" },
  { id: "capture_time", label: "Original capture time" },
];

function highlightedExcerpt(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let bold = false;
  for (const piece of text.split(/([«»])/)) {
    if (piece === "«") bold = true;
    else if (piece === "»") bold = false;
    else if (piece) parts.push(bold ? <strong key={parts.length} className="font-bold text-ink">{piece}</strong> : piece);
  }
  return parts;
}

export function PreviewPane({ result, metadata, metadataLoading, metadataError, imageMetadata, imageMetadataLoading, imageMetadataError, faces = [], faceOverlayEnabled = false, faceOverlayLoading = false, faceOverlayError = null, onOpenLightbox, onFindSimilar, onClose }: Props) {
  const [previewError, setPreviewError] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [playingVideo, setPlayingVideo] = useState(false);
  const [playbackError, setPlaybackError] = useState(false);
  const [expandedExcerpt, setExpandedExcerpt] = useState(false);
  const [faceBoxesVisible, setFaceBoxesVisible] = useState(false);
  const [mediaSize, setMediaSize] = useState<{ w: number; h: number } | null>(null);
  const [page, setPage] = useState(() =>
    (result.segment === "page" || result.segment === "page_image") && result.loc != null && result.loc >= 1
      ? Math.floor(result.loc) : 1);
  const initialTime = Math.max(0, result.kind === "video" || result.kind === "audio" ? result.loc ?? 0 : 0);
  const [position, setPosition] = useState(initialTime);
  const [timeInput, setTimeInput] = useState(String(initialTime));
  const [timeError, setTimeError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const Icon = result.kind === "video" ? Video : result.kind === "audio" ? AudioLines : result.kind === "image" || result.kind === "screenshot" ? ImageIcon : FileText;
  const photography = result.kind === "image" || result.kind === "screenshot" || result.kind === "video";
  const facesAtPosition = result.kind === "video"
    ? faces.filter((face) => face.frame_ms != null && Math.abs(face.frame_ms / 1000 - position) <= 0.6)
    : faces.filter((face) => face.frame_ms == null);
  const pageCountValue = Number(metadata?.metadata?.pages ?? result.metadata?.pages);
  const pageCount = Number.isInteger(pageCountValue) && pageCountValue > 0 ? pageCountValue : null;
  const durationValue = Number(metadata?.metadata?.duration ?? result.metadata?.duration);
  const duration = Number.isFinite(durationValue) && durationValue > 0 ? durationValue : null;
  const previewUrl = result.engine_kind === "pdf" && result.preview_url
    ? `/api/media/${encodeURIComponent(result.id)}/preview?loc=${page}`
    : result.kind === "video" && result.preview_url
      ? `/api/media/${encodeURIComponent(result.id)}/frame?at=${position}` : result.preview_url;
  function navigateTime() {
    const time = Number(timeInput);
    const player = result.kind === "video" ? videoRef.current : audioRef.current;
    const playerDuration = player && Number.isFinite(player.duration) ? player.duration : null;
    const maximum = duration != null && playerDuration != null
      ? Math.min(duration, playerDuration) : duration ?? playerDuration;
    if (!timeInput.trim() || !Number.isFinite(time) || time < 0 || (maximum != null && time > maximum)) {
      setTimeError(maximum != null ? `Enter a time between 0 and ${maximum} seconds.` : "Enter a non-negative time in seconds.");
      return;
    }
    setTimeError(null);
    setPreviewError(false);
    setPosition(time);
    if (player && playerDuration != null) player.currentTime = time;
  }
  async function downloadOriginal() {
    setDownloadError(null);
    try {
      await archiveApi.mediaMetadata(result.id);
      const downloadUrl =
        typeof result.download_url === "string" && result.download_url.startsWith("/api/media/")
          ? result.download_url
          : `/api/media/${encodeURIComponent(result.id)}/download`;
      window.location.assign(downloadUrl);
    } catch (error) {
      setDownloadError(error instanceof ArchiveApiError && error.status === 404
        ? "This result link has expired. Search again to refresh it."
        : error instanceof Error ? error.message : "Could not retrieve this file.");
    }
  }
  async function openLocally() {
    setDownloadError(null);
    try {
      await archiveApi.openLocal(result.id);
    } catch (error) {
      setDownloadError(error instanceof ArchiveApiError && error.status === 404
        ? "This result link has expired. Search again to refresh it."
        : error instanceof Error ? error.message : "Could not open this file locally.");
    }
  }
  return (
    <aside aria-label="Selected result preview" className="iihs-panel-enter flex flex-1 flex-col border-rule-grey/45 bg-sand-light/55 xl:border-l">
      {onClose ? (
        <div className="flex items-center justify-between gap-3 border-b border-rule-grey/40 bg-warm-sand/65 px-5 py-2.5 xl:hidden">
          <span className="truncate font-serif text-sm text-ink">{result.name}</span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview drawer"
            className="shrink-0 rounded border border-rule-grey/55 bg-white px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:border-brick hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
          >
            Close
          </button>
        </div>
      ) : null}
      <div className="relative mx-5 mt-5 aspect-[4/3] overflow-hidden rounded-lg border border-rule-grey/40 bg-white shadow-[0_1px_3px_rgba(34,34,34,0.04)]">
        {result.kind === "video" && playingVideo ? (
          <video ref={videoRef} controls preload="metadata" aria-label={`Play ${result.name}`} className="h-full w-full object-contain"
            src={archiveApi.mediaStreamUrl(result.id)}
            onLoadedMetadata={(event) => {
              if (event.currentTarget.videoWidth > 0 && event.currentTarget.videoHeight > 0) {
                setMediaSize({ w: event.currentTarget.videoWidth, h: event.currentTarget.videoHeight });
              }
              if (Number.isFinite(event.currentTarget.duration)) {
                event.currentTarget.currentTime = Math.min(position, event.currentTarget.duration);
              }
            }}
            onError={() => setPlaybackError(true)} />
        ) : previewUrl && !previewError ? (
          <Image
            key={previewUrl}
            src={previewUrl}
            alt={`Preview of ${result.name}`}
            fill
            sizes="(max-width: 1279px) 100vw, 512px"
            unoptimized
            onLoad={(event) => {
              const img = event.currentTarget;
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                setMediaSize({ w: img.naturalWidth, h: img.naturalHeight });
              }
            }}
            onError={() => setPreviewError(true)}
            className="object-contain"
          />
        ) : (
          <div className="grid h-full place-items-center text-brick/70"><Icon aria-hidden="true" className="size-12" strokeWidth={1.25} /></div>
        )}
        {faceBoxesVisible && facesAtPosition.length ? (() => {
          const vw = mediaSize?.w ?? 1;
          const vh = mediaSize?.h ?? 1;
          const strokeW = mediaSize ? Math.max(2, Math.min(vw, vh) * 0.005) : 0.004;
          const fontSize = mediaSize ? Math.max(12, Math.min(vw, vh) * 0.028) : 0.02;
          const labelStroke = strokeW * 0.4;
          const labelPad = fontSize * 0.35;
          return <svg aria-label="Recognized face locations" className="pointer-events-none absolute inset-0 size-full" viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio="xMidYMid meet">
            {facesAtPosition.map((face, index) => {
              const [bx, by, bw, bh] = face.bbox;
              const x = bx * vw;
              const y = by * vh;
              const width = bw * vw;
              const height = bh * vh;
              return <g key={`${face.person_id}-${face.frame_ms ?? "image"}-${index}`}>
                <rect x={x} y={y} width={width} height={height} fill="none" stroke="#8c2914" strokeWidth={strokeW} rx={strokeW} />
                <text x={x} y={Math.max(fontSize + labelPad, y - labelPad)} fill="white" stroke="#222222" strokeWidth={labelStroke} paintOrder="stroke" fontSize={fontSize} fontWeight="600">{face.name}</text>
              </g>;
            })}
          </svg>;
        })() : null}
        {!photography && (result.engine_kind === "pdf" || result.location) ? <span className="absolute bottom-2.5 left-2.5 rounded bg-ink/75 px-2 py-0.5 font-mono text-[11px] tabular-nums text-white">{result.engine_kind === "pdf" ? `p. ${page}` : result.location}</span> : null}
        {onOpenLightbox ? (
          <button
            type="button"
            onClick={onOpenLightbox}
            aria-label={`Expand ${result.name} in lightbox`}
            className="absolute right-2.5 top-2.5 z-10 inline-flex h-7 items-center rounded border border-rule-grey/55 bg-white/95 px-2.5 text-xs font-medium text-ink shadow-[0_1px_3px_rgba(34,34,34,0.12)] transition-colors hover:border-brick hover:bg-warm-sand hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
          >
            Expand
          </button>
        ) : null}
      </div>
      <div className="flex flex-1 flex-col px-5 pb-5 pt-4">
        {faceOverlayEnabled && photography ? <div className="mb-3 rounded-md border border-rule-grey/35 bg-white px-3 py-2.5">
          <button type="button" aria-pressed={faceBoxesVisible} onClick={() => setFaceBoxesVisible((visible) => !visible)}
            className="text-xs font-medium text-brick underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-brick">
            {faceBoxesVisible ? "Hide face boxes" : "Show face boxes"}
          </button>
          {faceOverlayLoading ? <p role="status" className="mt-1 text-xs text-ink/60">Loading face locations…</p> : null}
          {faceOverlayError ? <p role="alert" className="mt-1 text-xs text-brick">{faceOverlayError}</p> : null}
          {faceBoxesVisible && !faceOverlayLoading && !faceOverlayError && !facesAtPosition.length ? <p className="mt-1 text-xs text-ink/60">No face locations for this preview moment.</p> : null}
          {facesAtPosition.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Recognized people">
              {facesAtPosition.map((face, index) => (
                <span key={`${face.person_id}-chip-${index}`} className="inline-flex items-center gap-1.5 rounded-md border border-rule-grey/35 bg-sand-light/80 px-2 py-0.5 text-xs text-ink">
                  <span className="font-medium">{face.name}</span>
                  {face.confidence != null ? (
                    <span className="font-mono text-[11px] tabular-nums text-brick">{Math.round(face.confidence)}%</span>
                  ) : null}
                </span>
              ))}
            </div>
          ) : null}
        </div> : null}
        {result.kind === "video" && !playingVideo ? <Button type="button" variant="outline" className="h-9" onClick={() => setPlayingVideo(true)}>Play video</Button> : null}
        {result.kind === "audio" ? <audio ref={audioRef} controls preload="metadata" aria-label={`Play ${result.name}`} className="w-full"
          src={archiveApi.mediaStreamUrl(result.id)}
          onLoadedMetadata={(event) => {
            if (Number.isFinite(event.currentTarget.duration)) {
              event.currentTarget.currentTime = Math.min(position, event.currentTarget.duration);
            }
          }}
          onError={() => setPlaybackError(true)} /> : null}
        {playbackError ? <p role="alert" className="mt-2 text-xs text-brick">Playback is unavailable in this browser. You can download the original.</p> : null}
        {result.engine_kind === "pdf" ? <div className="mt-3 flex items-center justify-between gap-2 rounded-md border border-rule-grey/40 bg-white px-2.5 py-2" aria-label="PDF page navigation">
          <Button type="button" variant="outline" size="small" className="h-8 px-2.5 text-xs" disabled={page <= 1} onClick={() => { setPreviewError(false); setPage((value) => value - 1); }}>Previous</Button>
          <span className="font-mono text-xs tabular-nums text-ink/75">Page {page}{pageCount ? ` of ${pageCount}` : ""}</span>
          <Button type="button" variant="outline" size="small" className="h-8 px-2.5 text-xs" disabled={pageCount != null && page >= pageCount} onClick={() => { setPreviewError(false); setPage((value) => value + 1); }}>Next</Button>
        </div> : null}
        {result.kind === "video" || result.kind === "audio" ? <div className="mt-3 rounded-md border border-rule-grey/40 bg-white p-3">
          <div className="flex items-end gap-2">
            <label className="min-w-0 flex-1 text-xs font-medium text-ink/70">Time (seconds)
              <input type="number" min="0" max={duration ?? undefined} step="any" value={timeInput}
                onChange={(event) => { setTimeInput(event.target.value); setTimeError(null); }}
                className="mt-1 h-9 w-full rounded-md border border-rule-grey/55 bg-sand-light/40 px-2.5 font-mono text-sm tabular-nums text-ink outline-none transition-colors focus:border-brick focus:bg-white focus:ring-2 focus:ring-brick/12" />
            </label>
            <Button type="button" variant="outline" size="small" className="h-9" onClick={navigateTime}>Go</Button>
          </div>
          {timeError ? <p role="alert" className="mt-1.5 text-xs text-brick">{timeError}</p> : null}
        </div> : null}
        {!photography ? <h2 className="mt-3 break-words font-serif text-lg font-normal leading-6 tracking-[-0.015em] text-ink">{result.name}</h2> : null}
        {!photography ? <p className="mt-1 break-all text-xs text-ink/65">{result.folder}</p> : null}
        {!photography ? <p className="mt-1 truncate font-mono text-xs tabular-nums text-ink/60">{metadataLoading ? "Loading metadata…" : result.details}</p> : null}
        {!photography && metadata?.metadata && Object.entries(metadata.metadata).length ? <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 rounded-md border border-rule-grey/35 bg-white p-3 text-xs text-ink/70">{Object.entries(metadata.metadata).slice(0, 4).map(([key, value]) => <div key={key} className="min-w-0"><dt className="capitalize text-ink/55">{key.replaceAll("_", " ")}</dt><dd className="mt-0.5 truncate font-mono font-medium tabular-nums text-ink">{value}</dd></div>)}</dl> : null}
        {photography ? <section aria-label="File information" className="mt-4 border-t border-rule-grey/45 pt-4">
          <h3 className="text-xs font-semibold text-ink">File information</h3>
          <dl className="mt-2.5 divide-y divide-rule-grey/45 rounded-md border border-rule-grey/45 bg-white px-3">
            {([
              ["Filename", result.name || "Not available", false],
              ["Type", result.kind || "Not available", false],
              ["Size", metadataLoading ? "Loading…" : metadata?.current_size != null ? formatBytes(metadata.current_size) : "Not available", true],
              ["Dimensions", imageMetadataLoading ? "Loading…" : imageMetadata?.dimensions || "Not available", true],
              ["Source-relative location", metadataLoading ? "Loading…" : metadata?.source_relative_path || "Not available", false],
            ] as const).map(([label, value, isMono]) => <div key={label} className="grid grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] items-baseline gap-3 py-2 text-xs leading-5">
              <dt className="text-ink/60">{label}</dt>
              <dd className={`break-all text-right font-medium text-ink tabular-nums ${isMono ? "font-mono" : ""}`}>{value}</dd>
            </div>)}
          </dl>
        </section> : null}
        {photography ? <section aria-label="Photography metadata" className="mt-4 border-t border-rule-grey/45 pt-4">
          <h3 className="text-xs font-semibold text-ink">Photography details</h3>
          {imageMetadataLoading ? <p role="status" className="mt-2 text-xs text-ink/65">Reading embedded metadata…</p> : null}
          {imageMetadataError ? <p role="alert" className="mt-2 text-xs text-brick">{imageMetadataError}</p> : null}
          {!imageMetadataLoading ? <dl className="mt-2.5 divide-y divide-rule-grey/45 rounded-md border border-rule-grey/45 bg-white px-3">
            {photographyFields.map((field) => {
              const isTechnical = ["aperture", "iso", "shutter_speed", "exposure_compensation", "capture_time"].includes(field.id);
              return <div key={field.id} className="grid grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] items-baseline gap-3 py-2 text-xs leading-5">
                <dt className="text-ink/60">{field.label}</dt>
                <dd className={`break-words text-right font-medium text-ink tabular-nums ${isTechnical ? "font-mono" : ""}`}>{imageMetadata?.[field.id] || "Not available"}</dd>
              </div>;
            })}
          </dl> : null}
        </section> : null}
        <div className="mt-4 rounded-md border border-rule-grey/40 border-l-2 border-l-brick bg-white p-3.5">
          <p className="text-xs font-medium text-ink">{result.reason}</p>
          {result.excerpt ? <>
            <p className={`mt-1.5 whitespace-pre-wrap text-sm leading-5 text-ink/75 ${expandedExcerpt ? "" : "line-clamp-3"}`}>{highlightedExcerpt(result.excerpt)}</p>
            <button type="button" aria-expanded={expandedExcerpt}
              onClick={() => setExpandedExcerpt((expanded) => !expanded)}
              className="mt-2 text-xs font-medium text-brick underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-brick">
              {expandedExcerpt ? "Show less" : "Show full excerpt"}
            </button>
          </> : null}
        </div>
        <div className="mt-4 flex flex-wrap gap-2 border-t border-rule-grey/35 pt-4">
          <Button type="button" className="h-9" onClick={downloadOriginal}>Download original</Button>
          <Button type="button" variant="outline" className="h-9" onClick={openLocally}>Open in Preview</Button>
          {onFindSimilar ? (
            <Button
              type="button"
              variant="outline"
              className="h-9 gap-1.5"
              onClick={() => onFindSimilar(result)}
            >
              <ScanSearch aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
              <span>Find similar</span>
            </Button>
          ) : null}
        </div>
        {downloadError || metadataError ? <p role="alert" className="mt-2 text-xs text-brick">{downloadError ?? metadataError}</p> : previewError ? <p role="alert" className="mt-2 text-xs text-brick">Preview unavailable for this page or media.</p> : !photography ? <p className="mt-2.5 font-mono text-[11px] tabular-nums text-ink/60">{result.location ? `Source location: ${result.location}` : "Preview and metadata from DigUp."}</p> : null}
      </div>
    </aside>
  );
}
