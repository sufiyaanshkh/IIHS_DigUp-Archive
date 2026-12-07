type Props = { resultCount: number; query: string; engineReady: boolean; backendUnavailable: boolean; indexedFiles: number; searchError: string | null };

const BUILD_VERSION = process.env.NEXT_PUBLIC_BUILD_VERSION || "v0.1-eod";
const FEEDBACK_URL = process.env.NEXT_PUBLIC_FEEDBACK_URL || "";

export function StatusBar({ resultCount, query, engineReady, backendUnavailable, indexedFiles, searchError }: Props) {
  const trimmedFeedbackUrl = FEEDBACK_URL.trim();
  const safeFeedbackUrl = /^https?:\/\//i.test(trimmedFeedbackUrl) ? trimmedFeedbackUrl : "";
  const feedbackHref = safeFeedbackUrl
    ? `${safeFeedbackUrl}${safeFeedbackUrl.includes("?") ? "&" : "?"}version=${encodeURIComponent(BUILD_VERSION)}`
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
    <footer className="flex min-h-9 shrink-0 items-center justify-between gap-3 border-t border-rule-grey/45 bg-sand-light/60 px-4 text-xs text-ink/70 sm:px-6">
      <span className="flex min-w-0 items-center gap-2" role={searchError || backendUnavailable ? "status" : undefined}>
        <span
          aria-hidden="true"
          className={`size-1.5 shrink-0 rounded-full ${searchError || backendUnavailable ? "bg-brick" : engineReady ? "bg-emerald-700" : "bg-rule-grey"}`}
        />
        <span className="truncate">{statusText}</span>
      </span>
      <div className="flex shrink-0 items-center gap-3">
        <span className="font-mono tabular-nums text-ink/80">{resultCount} {resultCount === 1 ? "result" : "results"}</span>
        {feedbackHref ? (
          <a href={feedbackHref} target="_blank" rel="noopener noreferrer" className="font-medium text-brick underline-offset-2 hover:underline">
            Send feedback
          </a>
        ) : null}
        <span className="hidden font-mono text-[11px] tabular-nums text-ink/45 sm:inline">{BUILD_VERSION}</span>
      </div>
    </footer>
  );
}
