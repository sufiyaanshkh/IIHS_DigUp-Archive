import type { IndexingStatus } from "@/lib/archive-types";

export type IndexingRootSummary = NonNullable<IndexingStatus["roots"]>[number];

export type FolderKindCount = {
  kind: "image" | "screenshot" | "document" | "audio" | "video" | "code";
  count: number;
};

export type FormattedFolderSummary = {
  notConnected: boolean;
  headline: string;
  detail: string | null;
  kindCounts: FolderKindCount[];
};

const KIND_ORDER: FolderKindCount["kind"][] = [
  "image",
  "screenshot",
  "document",
  "audio",
  "video",
  "code",
];

function formatNumber(value: number): string {
  return value.toLocaleString("en-US");
}

export function formatFolderSummary(
  folder: { available: boolean },
  summary?: IndexingRootSummary,
): FormattedFolderSummary {
  const notConnected = !folder.available || summary?.missing === true;
  if (!summary) {
    return {
      notConnected,
      headline: notConnected ? "Kept for when it's back" : "Not indexed yet",
      detail: null,
      kindCounts: [],
    };
  }

  const total = Math.max(summary.files, summary.indexed + summary.pending + summary.failed);
  const parts: string[] = [];
  if (summary.failed > 0) parts.push(`${formatNumber(summary.failed)} couldn't be read`);
  if (summary.pending > 0) parts.push(`${formatNumber(summary.pending)} waiting`);
  if (summary.unfinished > 0) parts.push(`${formatNumber(summary.unfinished)} finishing`);
  if (summary.skipped > 0) parts.push(`${formatNumber(summary.skipped)} not read`);

  const kindCounts: FolderKindCount[] = [];
  const rawKinds = summary.kinds ?? {};
  for (const kind of KIND_ORDER) {
    const count = Number(rawKinds[kind] ?? 0);
    if (count > 0) kindCounts.push({ kind, count });
  }

  return {
    notConnected,
    headline: notConnected
      ? "Kept for when it's back"
      : `${formatNumber(summary.indexed)} of ${formatNumber(total)} indexed`,
    detail: parts.length ? parts.join(" · ") : null,
    kindCounts,
  };
}
