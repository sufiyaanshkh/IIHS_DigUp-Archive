"use client";

import Link from "next/link";
import { ChevronDown, ChevronRight, HardDrive } from "lucide-react";
import { useState } from "react";
import type { CatalogOfflineMatch } from "@/lib/catalog-api";

function formatStorageGb(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(2)} TB`;
  return `${value.toFixed(1)} GB`;
}

function healthDotClass(health: string | null | undefined): string {
  const normalized = (health ?? "").trim().toLowerCase();
  if (normalized === "critical" || normalized === "dead" || normalized === "poor" || normalized === "failed") {
    return "bg-brick";
  }
  if (normalized === "good" || normalized === "healthy") {
    return "bg-ink/75";
  }
  if (normalized === "ok" || normalized === "fair") {
    return "bg-ink/45";
  }
  return "bg-rule-grey";
}

export function OfflineMatchesStrip({
  matches,
  total,
  defaultExpanded = true,
}: {
  matches: CatalogOfflineMatch[];
  total: number;
  defaultExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  if (!matches || matches.length === 0) {
    return null;
  }

  const displayTotal = total > 0 ? total : matches.length;

  return (
    <aside
      aria-label="Offline drive matches"
      className="shrink-0 border-b border-rule-grey/35 bg-sand-light/65 px-4 py-2.5 sm:px-6"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="inline-flex items-center gap-2 text-xs font-medium text-ink transition-colors hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
        >
          {expanded ? (
            <ChevronDown aria-hidden="true" className="size-3.5 text-ink/60" />
          ) : (
            <ChevronRight aria-hidden="true" className="size-3.5 text-ink/60" />
          )}
          <HardDrive aria-hidden="true" className="size-3.5 text-brick" />
          <span>
            Also on offline drives (<span className="font-mono tabular-nums">{displayTotal}</span>)
          </span>
        </button>

        <Link
          href="/projects"
          className="text-[11px] font-medium text-brick underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-brick"
        >
          Open Projects Atlas
        </Link>
      </div>

      {expanded ? (
        <ul className="mt-2 divide-y divide-rule-grey/25 rounded-md border border-rule-grey/35 bg-white">
          {matches.map((match) => {
            const driveName = match.drive_display_name || match.sheet_name;
            const projectHref = match.project_slug
              ? `/projects/${encodeURIComponent(match.project_slug)}`
              : "/drives";
            return (
              <li
                key={`${match.drive_id}-${match.folder_id}`}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-1.5 text-xs"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span
                    title={`Drive health: ${match.drive_health || "Unknown"}`}
                    aria-hidden="true"
                    className={`size-2 shrink-0 rounded-full ${healthDotClass(match.drive_health)}`}
                  />
                  <span className="shrink-0 font-medium text-ink">{driveName}</span>
                  <span aria-hidden="true" className="text-ink/35">/</span>
                  <span title={match.folder_name} className="truncate text-ink/80">
                    {match.folder_name}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {match.project_name ? (
                    <Link
                      href={projectHref}
                      className="rounded border border-rule-grey/45 bg-warm-sand/75 px-1.5 py-0.5 text-[11px] font-medium text-ink transition-colors hover:border-brick/50 hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
                    >
                      {match.project_name}
                    </Link>
                  ) : null}
                  {match.parsed_year ? (
                    <span className="rounded border border-rule-grey/40 bg-sand-light px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink/75">
                      {match.parsed_year}
                    </span>
                  ) : null}
                  {match.parsed_city ? (
                    <span className="rounded border border-rule-grey/40 bg-sand-light px-1.5 py-0.5 text-[10px] text-ink/75">
                      {match.parsed_city}
                    </span>
                  ) : null}
                  <span className="min-w-[54px] text-right font-mono text-[11px] tabular-nums text-ink/65">
                    {formatStorageGb(match.effective_size_gb)}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </aside>
  );
}
