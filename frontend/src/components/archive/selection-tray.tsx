"use client";

import { Columns2, Download, X } from "lucide-react";

export function SelectionTray({
  count,
  onCompare,
  onDownload,
  onClear,
}: {
  count: number;
  onCompare: () => void;
  onDownload: () => void;
  onClear: () => void;
}) {
  if (count <= 0) return null;

  const canCompare = count >= 2 && count <= 4;

  return (
    <div
      role="region"
      aria-label="Selection actions"
      className="fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2.5 rounded-lg border border-rule-grey/35 bg-ink px-3.5 py-2 text-white shadow-[0_8px_24px_rgba(34,34,34,0.28)] sm:gap-3 sm:px-4"
    >
      <span className="whitespace-nowrap font-mono text-xs font-medium tabular-nums text-warm-sand">
        {count} selected
      </span>

      <span aria-hidden="true" className="h-4 w-px bg-white/20" />

      <button
        type="button"
        disabled={!canCompare}
        title={canCompare ? "Compare selected items side by side" : "Select 2 to 4 items to compare"}
        onClick={onCompare}
        className={`inline-flex h-8 items-center gap-1.5 rounded border px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick ${
          canCompare
            ? "border-brick bg-brick text-white hover:bg-brick/90"
            : "cursor-not-allowed border-white/15 bg-white/5 text-white/40"
        }`}
      >
        <Columns2 aria-hidden="true" className="size-3.5" />
        Compare
      </button>

      <button
        type="button"
        onClick={onDownload}
        className="inline-flex h-8 items-center gap-1.5 rounded border border-white/25 bg-transparent px-3 text-xs font-medium text-white transition-colors hover:border-white/45 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
      >
        <Download aria-hidden="true" className="size-3.5" />
        Download
      </button>

      <button
        type="button"
        onClick={onClear}
        className="inline-flex h-8 items-center gap-1 rounded border border-transparent px-2 text-xs font-medium text-white/75 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
      >
        <X aria-hidden="true" className="size-3.5" />
        Clear
      </button>
    </div>
  );
}
