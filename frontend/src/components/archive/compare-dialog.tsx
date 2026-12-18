"use client";

import Image from "next/image";
import { useQueries } from "@tanstack/react-query";
import {
  AudioLines,
  Code2,
  FileText,
  Image as ImageIcon,
  Video,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { archiveApi } from "@/lib/archive-api";
import {
  formatBytes,
  type ImageMetadata,
  type ResultKind,
  type SearchHit,
} from "@/lib/archive-types";

export type SearchResult = SearchHit;

const specRows: Array<{
  key: keyof ImageMetadata;
  label: string;
  mono?: boolean;
}> = [
  { key: "camera", label: "Camera" },
  { key: "lens", label: "Lens" },
  { key: "aperture", label: "Aperture", mono: true },
  { key: "shutter_speed", label: "Shutter speed", mono: true },
  { key: "iso", label: "ISO", mono: true },
  { key: "dimensions", label: "Dimensions", mono: true },
  { key: "capture_time", label: "Capture time", mono: true },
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

export function CompareDialog({
  results,
  onClose,
  onRemove,
}: {
  results: SearchResult[];
  onClose: () => void;
  onRemove?: (id: string) => void;
}) {
  const [failedPreviews, setFailedPreviews] = useState<Record<string, boolean>>({});
  const items = results.slice(0, 4);

  const mediaQueries = useQueries({
    queries: items.map((item) => ({
      queryKey: ["media-metadata", item.id],
      queryFn: () => archiveApi.mediaMetadata(item.id),
      enabled: items.length > 0,
    })),
  });

  const imageQueries = useQueries({
    queries: items.map((item) => ({
      queryKey: ["image-metadata", item.id],
      queryFn: () => archiveApi.imageMetadata(item.id),
      enabled:
        items.length > 0 &&
        (item.kind === "image" || item.kind === "screenshot" || item.kind === "video"),
    })),
  });

  useEffect(() => {
    if (items.length === 0) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [items.length, onClose]);

  if (items.length === 0) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="compare-dialog-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/65 p-4 sm:p-6"
    >
      <div className="flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-lg border border-rule-grey/80 bg-warm-sand text-ink shadow-[0_16px_40px_rgba(34,34,34,0.22)]">
        {/* Editorial header */}
        <header className="flex items-center justify-between gap-4 border-b border-rule-grey/60 bg-sand-light px-5 py-3.5">
          <div className="flex items-baseline gap-3">
            <h2
              id="compare-dialog-title"
              className="font-serif text-xl font-normal tracking-[-0.015em] text-ink"
            >
              Compare items
            </h2>
            <span className="font-mono text-xs tabular-nums text-ink/60">
              {items.length} {items.length === 1 ? "item" : "items"}
            </span>
          </div>
          <button
            type="button"
            aria-label="Close comparison"
            onClick={onClose}
            className="inline-flex h-8 items-center gap-1.5 rounded border border-rule-grey/65 bg-white px-2.5 text-xs font-medium text-ink transition-colors hover:border-ink/45 hover:bg-warm-sand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
          >
            <X aria-hidden="true" className="size-3.5" />
            <kbd className="font-mono text-[10px] text-ink/60">Esc</kbd>
          </button>
        </header>

        {/* Scrollable comparison body */}
        <div className="flex-1 overflow-auto bg-white p-5">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[600px] table-fixed border-collapse text-left">
              <thead>
                <tr className="align-top">
                  <th
                    scope="col"
                    className="w-36 border-b border-rule-grey/50 pb-4 pr-4 align-bottom text-xs font-semibold text-brick"
                  >
                    Specification
                  </th>
                  {items.map((item, index) => {
                    const media = mediaQueries[index]?.data;
                    const size = media?.current_size ?? item.size;
                    return (
                      <th
                        key={item.id}
                        scope="col"
                        className="border-b border-rule-grey/50 px-2.5 pb-4 font-normal"
                      >
                        <div className="flex flex-col gap-2">
                          <div className="relative aspect-[4/3] w-full overflow-hidden rounded border border-rule-grey/45 bg-sand-light">
                            {item.preview_url && !failedPreviews[item.id] ? (
                              <Image
                                src={item.preview_url}
                                alt={item.name}
                                fill
                                sizes="(max-width: 1024px) 40vw, 280px"
                                unoptimized
                                onError={() =>
                                  setFailedPreviews((prev) => ({ ...prev, [item.id]: true }))
                                }
                                className="object-contain"
                              />
                            ) : (
                              <div className="grid size-full place-items-center text-brick/70">
                                <KindIcon kind={item.kind} className="size-8" />
                              </div>
                            )}
                            {onRemove ? (
                              <button
                                type="button"
                                aria-label={`Remove ${item.name} from comparison`}
                                onClick={() => onRemove(item.id)}
                                className="absolute right-1.5 top-1.5 inline-flex size-6 items-center justify-center rounded border border-rule-grey/50 bg-white/95 text-ink/75 transition-colors hover:border-brick hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
                              >
                                <X aria-hidden="true" className="size-3.5" />
                              </button>
                            ) : null}
                          </div>

                          <div className="min-w-0">
                            <p
                              title={item.name}
                              className="truncate text-sm font-semibold text-ink"
                            >
                              {item.name}
                            </p>
                            <p className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-ink/60">
                              {item.kind}
                              {size > 0 ? ` · ${formatBytes(size)}` : ""}
                            </p>
                          </div>
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>

              <tbody className="divide-y divide-rule-grey/30 text-xs">
                {specRows.map((row) => (
                  <tr key={row.key} className="hover:bg-sand-light/45">
                    <th
                      scope="row"
                      className="py-2.5 pr-4 font-medium text-ink/65"
                    >
                      {row.label}
                    </th>
                    {items.map((item, index) => {
                      const query = imageQueries[index];
                      const isPhoto =
                        item.kind === "image" ||
                        item.kind === "screenshot" ||
                        item.kind === "video";
                      const value = isPhoto ? query?.data?.[row.key] : null;
                      return (
                        <td
                          key={`${item.id}-${row.key}`}
                          className={`break-words px-2.5 py-2.5 text-ink ${
                            row.mono ? "font-mono tabular-nums" : ""
                          }`}
                        >
                          {!isPhoto ? (
                            <span className="text-ink/40">—</span>
                          ) : query?.isPending ? (
                            <span className="font-mono text-ink/40">Loading…</span>
                          ) : value ? (
                            value
                          ) : (
                            <span className="text-ink/40">—</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}

                <tr className="hover:bg-sand-light/45">
                  <th scope="row" className="py-2.5 pr-4 font-medium text-ink/65">
                    Location
                  </th>
                  {items.map((item, index) => {
                    const query = mediaQueries[index];
                    const path = query?.data?.source_relative_path || item.folder;
                    return (
                      <td
                        key={`${item.id}-location`}
                        className="break-all px-2.5 py-2.5 text-ink/80"
                      >
                        {query?.isPending && !path ? (
                          <span className="font-mono text-ink/40">Loading…</span>
                        ) : (
                          path || <span className="text-ink/40">—</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
