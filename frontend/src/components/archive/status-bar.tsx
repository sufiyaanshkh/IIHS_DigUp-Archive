type Props = { resultCount: number; query: string; engineReady: boolean; backendUnavailable: boolean; indexedFiles: number; searchError: string | null };

const BUILD_VERSION = process.env.NEXT_PUBLIC_BUILD_VERSION || "v0.1-eod";
const FEEDBACK_URL = process.env.NEXT_PUBLIC_FEEDBACK_URL || "";

export function StatusBar({ resultCount, query, engineReady, backendUnavailable, indexedFiles, searchError }: Props) {
  const feedbackHref = FEEDBACK_URL
    ? `${FEEDBACK_URL}${FEEDBACK_URL.includes("?") ? "&" : "?"}version=${encodeURIComponent(BUILD_VERSION)}`
    : "";
  const statusText = searchError
    ?? (backendUnavailable
      ? "Archive is offline — try refreshing or contact IIHS IT"
      : query
        ? `${indexedFiles} files searchable${engineReady ? " · Ready" : " · Warming up search…"}`
        : engineReady
          ? `Ready · ${indexedFiles} files searchable`
          : "Warming up search…");

  return (
    <footer className="flex min-h-10 shrink-0 items-center justify-between gap-3 border-t border-rule-grey/45 bg-white px-4 text-xs text-ink/75 sm:px-5">
      <span className="min-w-0 truncate" role={searchError || backendUnavailable ? "status" : undefined}>{statusText}</span>
      <div className="flex shrink-0 items-center gap-3">
        <span className="font-mono tabular-nums">{resultCount} {resultCount === 1 ? "result" : "results"}</span>
        {feedbackHref ? (
          <a href={feedbackHref} target="_blank" rel="noopener noreferrer" className="text-brick hover:underline">
            Send feedback
          </a>
        ) : null}
        <span className="hidden font-mono text-[11px] text-ink/45 sm:inline">{BUILD_VERSION}</span>
      </div>
    </footer>
  );
}
