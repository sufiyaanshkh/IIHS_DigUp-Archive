"use client";

import Image from "next/image";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { facesApi, type FaceReviewItem } from "@/lib/faces-api";

type ReviewDraft = { personId: string; reason: string };

function defaultDraft(item: FaceReviewItem): ReviewDraft {
  return { personId: item.person_id, reason: "" };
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
        setDrafts((current) => Object.fromEntries(queue.detections.map((item) => [
          item.detection_id,
          current[item.detection_id] ?? defaultDraft(item),
        ])));
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "The review queue could not be loaded.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; };
  }, [offset, reloadKey]);

  async function decide(item: FaceReviewItem, action: "confirm" | "reject" | "someone_else") {
    const draft = drafts[item.detection_id] ?? defaultDraft(item);
    if (!draft.reason.trim()) {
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
        reason: draft.reason.trim(),
      });
      setNotice(action === "confirm"
        ? decision.reference_added
          ? "Confirmed. A visually diverse reference was added."
          : `Confirmed. No reference was added (${decision.reference_reason.replace(/_/g, " ")}).`
        : decision.hard_negative_stored
          ? "Decision saved and encrypted hard-negative stored."
          : "Decision saved.");
      setReloadKey((value) => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The review decision could not be saved.");
    } finally {
      setBusyId(null);
    }
  }

  return <section className="mx-auto w-full max-w-6xl space-y-4 p-4 sm:p-6">
    <header>
      <Link href="/archive" className="inline-flex items-center gap-2 text-xs font-medium text-ink/60 transition-colors hover:text-brick">
        <ArrowLeft aria-hidden="true" className="size-4" /> Back to archive
      </Link>
      <h1 className="mt-3 text-xl font-semibold text-ink">People review queue</h1>
      <p className="mt-1 text-sm leading-6 text-ink/60">
        Review uncertain matches in priority order. Confirmed detections may add a diverse encrypted reference; rejected matches are retained as encrypted hard negatives.
      </p>
    </header>
    {error ? <p role="alert" className="rounded-md border border-brick/25 bg-white p-3 text-sm text-brick">{error}</p> : null}
    {notice ? <p role="status" className="rounded-md border border-rule-grey/35 bg-white p-3 text-sm text-ink">{notice}</p> : null}
    {loading ? <p role="status" className="text-sm text-ink/60">Loading review queue…</p> : null}
    {!loading && items.length === 0 ? <p className="rounded-md border border-rule-grey/35 bg-white p-4 text-sm text-ink/60">No detections are waiting for review.</p> : null}
    <div className="grid gap-4 lg:grid-cols-2">
      {items.map((item) => {
        const draft = drafts[item.detection_id] ?? defaultDraft(item);
        const isBusy = busyId === item.detection_id;
        const frame = item.frame_ms == null ? null : item.frame_ms / 1000;
        return <article key={item.detection_id} className="overflow-hidden rounded-lg border border-rule-grey/40 bg-white">
          <div className="relative aspect-[4/3] bg-sand-light">
            <Image src={item.preview_url} alt={`Review preview of ${item.name}`} fill unoptimized className="object-contain" />
            <svg aria-label="Face under review" className="pointer-events-none absolute inset-0 size-full" viewBox="0 0 1 1" preserveAspectRatio="xMidYMid meet">
              <rect x={item.bbox[0]} y={item.bbox[1]} width={item.bbox[2]} height={item.bbox[3]} fill="none" stroke="#a33b2d" strokeWidth="0.004" />
            </svg>
          </div>
          <div className="space-y-3 p-4">
            <div>
              <h2 className="text-sm font-semibold text-ink">{item.person_name}</h2>
              <p className="mt-1 text-xs text-ink/55">
                Proposed match · {item.kind}{frame == null ? "" : ` · ${frame.toFixed(1)} seconds`}
              </p>
            </div>
            <label className="block text-xs font-medium text-ink/70">
              Review reason
              <textarea value={draft.reason} maxLength={500} rows={2} disabled={isBusy}
                onChange={(event) => setDrafts((current) => ({
                  ...current,
                  [item.detection_id]: { ...draft, reason: event.target.value },
                }))}
                className="mt-1 w-full rounded-md border border-rule-grey/45 p-2 text-sm text-ink" />
            </label>
            <label className="block text-xs font-medium text-ink/70">
              If this is someone else, choose the correct enrolled person
              <select value={draft.personId} disabled={isBusy}
                onChange={(event) => setDrafts((current) => ({
                  ...current,
                  [item.detection_id]: { ...draft, personId: event.target.value },
                }))}
                className="mt-1 h-9 w-full rounded-md border border-rule-grey/45 bg-white px-2 text-sm text-ink">
                <option value="">Choose a person</option>
                {people.map((person) => <option key={person.id} value={person.id}>{person.display_name}</option>)}
              </select>
            </label>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="small" disabled={isBusy} onClick={() => void decide(item, "confirm")}>Confirm</Button>
              <Button type="button" variant="outline" size="small" disabled={isBusy} onClick={() => void decide(item, "someone_else")}>Someone else</Button>
              <Button type="button" variant="outline" size="small" disabled={isBusy} onClick={() => void decide(item, "reject")}>Reject</Button>
            </div>
          </div>
        </article>;
      })}
    </div>
    {total > 25 ? <div className="flex items-center justify-between">
      <Button type="button" variant="outline" size="small" disabled={offset === 0 || loading}
        onClick={() => { setLoading(true); setOffset(Math.max(0, offset - 25)); }}>Previous</Button>
      <span className="text-xs text-ink/55">{offset + 1}–{Math.min(offset + items.length, total)} of {total}</span>
      <Button type="button" variant="outline" size="small" disabled={offset + 25 >= total || loading}
        onClick={() => { setLoading(true); setOffset(offset + 25); }}>Next</Button>
    </div> : null}
  </section>;
}
