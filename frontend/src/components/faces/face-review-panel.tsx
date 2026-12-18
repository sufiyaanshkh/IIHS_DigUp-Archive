"use client";

import Image from "next/image";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { facesApi, type FaceReviewItem } from "@/lib/faces-api";

type ReviewDraft = { personId: string; reason: string };

type ReviewItemWithScore = FaceReviewItem & {
  confidence?: number | null;
  similarity?: number | null;
  score?: number | null;
};

function defaultDraft(item: FaceReviewItem): ReviewDraft {
  return { personId: item.person_id, reason: "" };
}

function extractConfidencePercent(item: FaceReviewItem): number | null {
  const scored = item as ReviewItemWithScore;
  const raw = scored.confidence ?? scored.similarity ?? scored.score;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  const scaled = raw <= 1 ? raw * 100 : raw;
  return Math.max(0, Math.min(100, Math.round(scaled)));
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function FaceReviewPanel() {
  const [items, setItems] = useState<FaceReviewItem[]>([]);
  const [people, setPeople] = useState<Array<{ id: string; display_name: string }>>([]);
  const [drafts, setDrafts] = useState<Record<string, ReviewDraft>>({});
  const [offset, setOffset] = useState(0);
  const [reloadKey, setReloadKey] = useState(0);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [reviewedCount, setReviewedCount] = useState(0);

  const safeActiveIndex = items.length > 0 ? Math.min(activeIndex, items.length - 1) : 0;

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const [queue, options] = await Promise.all([
          facesApi.reviewQueue(25, offset),
          facesApi.searchPeople(),
        ]);
        if (!active) return;
        if (queue.detections.length === 0 && offset > 0) {
          setOffset(Math.max(0, offset - 25));
          return;
        }
        setError(null);
        setItems(queue.detections);
        setPeople(options);
        setTotal(queue.total);
        setDrafts((current) =>
          Object.fromEntries(
            queue.detections.map((item) => [
              item.detection_id,
              current[item.detection_id] ?? defaultDraft(item),
            ]),
          ),
        );
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "The review queue could not be loaded.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [offset, reloadKey]);

  const decide = useCallback(
    async (
      item: FaceReviewItem,
      action: "confirm" | "reject" | "someone_else",
      fallbackReason?: string,
    ) => {
      const draft = drafts[item.detection_id] ?? defaultDraft(item);
      const reason = draft.reason.trim() || fallbackReason || "";
      if (!reason) {
        setError("Enter a reason before recording this review decision.");
        return;
      }
      if (action === "someone_else" && (!draft.personId || draft.personId === item.person_id)) {
        setError("Choose a different enrolled person.");
        return;
      }
      setBusyId(item.detection_id);
      setError(null);
      setNotice(null);
      try {
        const decision = await facesApi.reviewDetection(item.detection_id, {
          action,
          ...(action === "someone_else" ? { person_id: draft.personId } : {}),
          reason,
        });
        setReviewedCount((count) => count + 1);
        setNotice(
          action === "confirm"
            ? decision.reference_added
              ? "Confirmed. A visually diverse reference was added."
              : `Confirmed. No reference was added (${decision.reference_reason.replace(/_/g, " ")}).`
            : decision.hard_negative_stored
              ? "Decision saved and encrypted hard-negative stored."
              : "Decision saved.",
        );
        setReloadKey((value) => value + 1);
      } catch (reasonErr) {
        setError(reasonErr instanceof Error ? reasonErr.message : "The review decision could not be saved.");
      } finally {
        setBusyId(null);
      }
    },
    [drafts],
  );

  useEffect(() => {
    if (loading || items.length === 0) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableElement(event.target)) return;
      if (busyId !== null) return;
      const activeItem = items[safeActiveIndex];
      if (!activeItem) return;
      const key = event.key.toLowerCase();
      if (key === "y") {
        event.preventDefault();
        void decide(activeItem, "confirm", "Confirmed via keyboard triage");
      } else if (key === "n") {
        event.preventDefault();
        void decide(activeItem, "reject", "Rejected via keyboard triage");
      } else if (key === "s") {
        event.preventDefault();
        if (items.length > 1) {
          setActiveIndex((current) => (Math.min(current, items.length - 1) + 1) % items.length);
        }
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [busyId, decide, items, loading, safeActiveIndex]);

  return (
    <main className="min-h-screen bg-sand-light p-2 sm:p-4">
      <section className="mx-auto flex min-h-[calc(100dvh-16px)] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-rule-grey/60 bg-white shadow-[0_12px_40px_rgba(34,34,34,0.08)] sm:min-h-[calc(100dvh-32px)]">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-rule-grey/45 bg-warm-sand/55 px-5 py-4 sm:px-8">
          <div className="min-w-0 max-w-2xl">
            <Link
              href="/archive"
              className="inline-flex items-center gap-2 text-xs font-medium text-ink/65 transition-colors hover:text-brick focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
            >
              <ArrowLeft aria-hidden="true" className="size-4" strokeWidth={1.6} />
              Back to archive
            </Link>
            <h1 className="mt-2 font-serif text-2xl font-medium tracking-tight text-ink">People review queue</h1>
            <p className="mt-1 text-sm leading-6 text-ink/65">
              Review uncertain matches in priority order. Confirmed detections may add a diverse encrypted reference;
              rejected matches are retained as encrypted hard negatives.
            </p>
          </div>
          {!loading ? (
            <div className="flex flex-wrap items-center gap-2">
              <div
                aria-label="Keyboard triage shortcuts"
                className="inline-flex items-center gap-2 rounded-md border border-rule-grey/45 bg-sand-light/85 px-2.5 py-1.5 text-xs text-ink/75"
              >
                <span className="inline-flex items-center gap-1">
                  <kbd className="rounded border border-rule-grey/55 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-brick">
                    Y
                  </kbd>
                  <span>Confirm</span>
                </span>
                <span aria-hidden="true" className="text-rule-grey">·</span>
                <span className="inline-flex items-center gap-1">
                  <kbd className="rounded border border-rule-grey/55 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-brick">
                    N
                  </kbd>
                  <span>Reject</span>
                </span>
                <span aria-hidden="true" className="text-rule-grey">·</span>
                <span className="inline-flex items-center gap-1">
                  <kbd className="rounded border border-rule-grey/55 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-ink/75">
                    S
                  </kbd>
                  <span>Skip</span>
                </span>
              </div>
              <span className="rounded-md border border-rule-grey/45 bg-warm-sand px-3 py-1.5 font-mono text-xs font-medium text-brick tabular-nums">
                {reviewedCount.toLocaleString("en-US")} reviewed
              </span>
              <span className="rounded-md border border-rule-grey/45 bg-white px-3 py-1.5 font-mono text-xs font-medium text-ink/75 tabular-nums">
                {total.toLocaleString("en-US")} pending
              </span>
            </div>
          ) : null}
        </header>

        <div className="flex-1 space-y-5 p-5 sm:p-8">
          {error ? (
            <p role="alert" className="rounded-md border border-brick/30 bg-brick/5 px-4 py-3 text-sm text-brick">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p role="status" className="rounded-md border border-emerald-800/20 bg-emerald-50/70 px-4 py-3 text-sm text-emerald-900">
              {notice}
            </p>
          ) : null}
          {loading ? (
            <p role="status" className="text-sm text-ink/60">
              Loading review queue…
            </p>
          ) : null}
          {!loading && items.length === 0 ? (
            <div className="rounded-lg border border-rule-grey/45 bg-sand-light/60 p-8 text-center">
              <p className="text-sm font-medium text-ink">No detections are waiting for review.</p>
            </div>
          ) : null}

          <div className="grid gap-5 lg:grid-cols-2">
            {items.map((item, index) => {
              const draft = drafts[item.detection_id] ?? defaultDraft(item);
              const isBusy = busyId === item.detection_id;
              const isActive = index === safeActiveIndex;
              const frame = item.frame_ms == null ? null : item.frame_ms / 1000;
              const confidencePct = extractConfidencePercent(item);
              return (
                <article
                  key={item.detection_id}
                  onClick={() => setActiveIndex(index)}
                  className={`overflow-hidden rounded-lg border bg-white transition-colors ${
                    isActive
                      ? "border-brick/75 ring-1 ring-brick/20"
                      : "border-rule-grey/45 hover:border-rule-grey/75"
                  }`}
                >
                  <div className="relative aspect-[4/3] bg-sand-light">
                    <Image
                      src={item.preview_url}
                      alt={`Review preview of ${item.name}`}
                      fill
                      unoptimized
                      className="object-contain"
                    />
                    <svg
                      aria-label="Face under review"
                      className="pointer-events-none absolute inset-0 size-full"
                      viewBox="0 0 1 1"
                      preserveAspectRatio="xMidYMid meet"
                    >
                      <rect
                        x={item.bbox[0]}
                        y={item.bbox[1]}
                        width={item.bbox[2]}
                        height={item.bbox[3]}
                        fill="none"
                        stroke="#8c2914"
                        strokeWidth="0.004"
                      />
                    </svg>
                    {isActive ? (
                      <span className="absolute left-2.5 top-2.5 rounded border border-brick/40 bg-warm-sand px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-brick">
                        Active
                      </span>
                    ) : null}
                  </div>

                  <div className="space-y-4 border-t border-rule-grey/35 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h2 className="text-sm font-semibold text-ink">{item.person_name}</h2>
                        <p className="mt-0.5 text-xs text-ink/60 tabular-nums">
                          Proposed match ({item.kind}
                          {frame == null ? "" : `, ${frame.toFixed(1)}s`})
                        </p>
                      </div>
                      <span className="truncate font-mono text-xs text-ink/50" title={item.name}>
                        {item.name}
                      </span>
                    </div>

                    <div className="space-y-1.5" aria-label="Match confidence">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-medium text-ink/65">Match confidence</span>
                        <span className="font-mono font-medium tabular-nums text-brick">
                          {confidencePct != null ? `${confidencePct}%` : "Review band"}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-warm-sand">
                        <div
                          className="h-full rounded-full bg-brick transition-[width] duration-200 motion-reduce:transition-none"
                          style={{ width: `${confidencePct ?? 62}%` }}
                        />
                      </div>
                    </div>

                    <label className="block text-xs font-medium text-ink/70">
                      Review reason
                      <textarea
                        value={draft.reason}
                        maxLength={500}
                        rows={2}
                        disabled={isBusy}
                        onChange={(event) =>
                          setDrafts((current) => ({
                            ...current,
                            [item.detection_id]: { ...draft, reason: event.target.value },
                          }))
                        }
                        className="mt-1.5 w-full rounded-md border border-rule-grey/55 bg-white p-2.5 text-sm text-ink outline-none transition-colors focus:border-brick focus:ring-2 focus:ring-brick/15"
                      />
                    </label>

                    <label className="block text-xs font-medium text-ink/70">
                      If this is someone else, choose the correct enrolled person
                      <select
                        value={draft.personId}
                        disabled={isBusy}
                        onChange={(event) =>
                          setDrafts((current) => ({
                            ...current,
                            [item.detection_id]: { ...draft, personId: event.target.value },
                          }))
                        }
                        className="mt-1.5 h-10 w-full rounded-md border border-rule-grey/55 bg-white px-2.5 text-sm text-ink outline-none transition-colors focus:border-brick focus:ring-2 focus:ring-brick/15"
                      >
                        <option value="">Choose a person</option>
                        {people.map((person) => (
                          <option key={person.id} value={person.id}>
                            {person.display_name}
                          </option>
                        ))}
                      </select>
                    </label>

                    <div className="flex flex-wrap items-center gap-2 border-t border-rule-grey/25 pt-3">
                      <Button
                        type="button"
                        size="small"
                        disabled={isBusy}
                        onClick={() => void decide(item, "confirm")}
                      >
                        Confirm
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="small"
                        disabled={isBusy}
                        onClick={() => void decide(item, "someone_else")}
                      >
                        Someone else
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="small"
                        disabled={isBusy}
                        onClick={() => void decide(item, "reject")}
                      >
                        Reject
                      </Button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {total > 25 ? (
            <div className="flex items-center justify-between border-t border-rule-grey/35 pt-4">
              <Button
                type="button"
                variant="outline"
                size="small"
                disabled={offset === 0 || loading}
                onClick={() => {
                  setLoading(true);
                  setOffset(Math.max(0, offset - 25));
                }}
              >
                Previous
              </Button>
              <span className="font-mono text-xs text-ink/65 tabular-nums">
                {(offset + 1).toLocaleString("en-US")}–{Math.min(offset + items.length, total).toLocaleString("en-US")}{" "}
                of {total.toLocaleString("en-US")}
              </span>
              <Button
                type="button"
                variant="outline"
                size="small"
                disabled={offset + 25 >= total || loading}
                onClick={() => {
                  setLoading(true);
                  setOffset(offset + 25);
                }}
              >
                Next
              </Button>
            </div>
          ) : null}
        </div>
      </section>
    </main>
  );
}
