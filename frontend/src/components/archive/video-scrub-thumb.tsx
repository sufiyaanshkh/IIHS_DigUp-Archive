"use client";

import { useState, type MouseEvent, type ReactNode, type SyntheticEvent } from "react";

export type VideoScrubThumbProps = {
  resultId: string;
  fallbackSrc: string;
  alt: string;
  className?: string;
  onFallbackError?: () => void;
  children?: ReactNode;
};

export function computeStoryboardFrameCount(naturalWidth: number, naturalHeight: number): number {
  if (!(naturalWidth > 0 && naturalHeight > 0)) return 1;
  const raw = Math.round(naturalWidth / Math.max(1, Math.round(naturalHeight * (16 / 9))));
  return Math.max(1, Math.min(12, raw));
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function VideoScrubThumb({
  resultId,
  fallbackSrc,
  alt,
  className = "",
  onFallbackError,
  children,
}: VideoScrubThumbProps) {
  const [trackedId, setTrackedId] = useState(resultId);
  const [hovering, setHovering] = useState(false);
  const [loadRequested, setLoadRequested] = useState(false);
  const [storyboardReady, setStoryboardReady] = useState(false);
  const [storyboardFailed, setStoryboardFailed] = useState(false);
  const [frameCount, setFrameCount] = useState(1);
  const [scrubRatio, setScrubRatio] = useState(0);

  if (trackedId !== resultId) {
    setTrackedId(resultId);
    setHovering(false);
    setLoadRequested(false);
    setStoryboardReady(false);
    setStoryboardFailed(false);
    setFrameCount(1);
    setScrubRatio(0);
  }

  const storyboardUrl = `/api/media/${encodeURIComponent(resultId)}/storyboard`;
  const isScrubbing = hovering && storyboardReady && !storyboardFailed;
  const frameIndex = Math.min(frameCount - 1, Math.floor(scrubRatio * frameCount));
  const percent = frameCount > 1 ? (frameIndex / (frameCount - 1)) * 100 : 0;

  const handleMouseEnter = () => {
    if (prefersReducedMotion()) return;
    setHovering(true);
    if (!storyboardFailed) {
      setLoadRequested(true);
    }
  };

  const handleMouseMove = (event: MouseEvent<HTMLDivElement>) => {
    if (!hovering || storyboardFailed) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width > 0) {
      const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
      setScrubRatio(ratio);
    }
  };

  const handleMouseLeave = () => {
    setHovering(false);
  };

  const handleStoryboardLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth, naturalHeight } = event.currentTarget;
    if (naturalWidth > 0 && naturalHeight > 0) {
      setFrameCount(computeStoryboardFrameCount(naturalWidth, naturalHeight));
      setStoryboardReady(true);
    } else {
      setStoryboardFailed(true);
      setStoryboardReady(false);
    }
  };

  const handleStoryboardError = () => {
    setStoryboardFailed(true);
    setStoryboardReady(false);
  };

  return (
    <div
      data-video-scrub={isScrubbing ? "active" : "idle"}
      onMouseEnter={handleMouseEnter}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      className={`relative overflow-hidden ${className}`.trim()}
    >
      {children ?? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={fallbackSrc}
          alt={alt}
          onError={onFallbackError}
          className="block h-full w-full object-cover"
        />
      )}

      {loadRequested && !storyboardFailed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={storyboardUrl}
          alt=""
          aria-hidden="true"
          data-storyboard-preload
          onLoad={handleStoryboardLoad}
          onError={handleStoryboardError}
          className="pointer-events-none absolute h-0 w-0 opacity-0"
        />
      ) : null}

      {isScrubbing ? (
        <>
          <div
            aria-hidden="true"
            data-storyboard-frame={frameIndex}
            className="pointer-events-none absolute inset-0 bg-no-repeat"
            style={{
              backgroundImage: `url("${storyboardUrl}")`,
              backgroundSize: `${frameCount * 100}% 100%`,
              backgroundPosition: `${percent}% 0`,
            }}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-ink/25"
          >
            <div
              data-storyboard-progress
              className="h-full bg-brick"
              style={{ width: `${Math.round(scrubRatio * 100)}%` }}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}
