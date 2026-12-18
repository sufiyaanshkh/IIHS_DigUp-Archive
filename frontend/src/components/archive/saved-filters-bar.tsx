"use client";

import { Bookmark, Plus, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { SavedFilter } from "@/lib/catalog-api";

export function SavedFiltersBar({
  filters,
  canSave = true,
  saving = false,
  deletingId = null,
  error = null,
  onApply,
  onSave,
  onDelete,
}: {
  filters: SavedFilter[];
  canSave?: boolean;
  saving?: boolean;
  deletingId?: number | null;
  error?: string | null;
  onApply: (filter: SavedFilter) => void;
  onSave: (name: string) => void;
  onDelete: (id: number) => void;
}) {
  const [composing, setComposing] = useState(false);
  const [draftName, setDraftName] = useState("");

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = draftName.trim();
    if (!trimmed) return;
    onSave(trimmed);
    setDraftName("");
    setComposing(false);
  }

  return (
    <div
      aria-label="Saved search views"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-rule-grey/35 bg-sand-light/45 px-4 py-1.5 text-xs sm:px-6"
    >
      <span className="inline-flex items-center gap-1.5 font-medium text-ink/60">
        <Bookmark aria-hidden="true" className="size-3.5 text-brick/80" />
        Saved views
      </span>

      {filters.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {filters.map((preset) => (
            <span
              key={preset.id}
              className="inline-flex items-center rounded border border-rule-grey/50 bg-white text-ink"
            >
              <button
                type="button"
                onClick={() => onApply(preset)}
                className="px-2 py-0.5 text-xs font-medium text-ink transition-colors hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
              >
                {preset.name}
              </button>
              <button
                type="button"
                aria-label={`Delete saved view ${preset.name}`}
                disabled={deletingId === preset.id}
                onClick={() => onDelete(preset.id)}
                className="grid size-5 place-items-center border-l border-rule-grey/35 text-ink/45 transition-colors hover:bg-sand-light hover:text-brick focus-visible:outline-2 focus-visible:outline-brick disabled:opacity-40"
              >
                <X aria-hidden="true" className="size-3" />
              </button>
            </span>
          ))}
        </div>
      ) : (
        <span className="text-ink/45">No saved views yet</span>
      )}

      {canSave ? (
        composing ? (
          <form onSubmit={handleSubmit} className="ml-auto flex items-center gap-1.5">
            <label className="sr-only" htmlFor="saved-view-name">
              Saved view name
            </label>
            <input
              id="saved-view-name"
              type="text"
              maxLength={80}
              value={draftName}
              onChange={(event) => setDraftName(event.target.value)}
              placeholder="View name…"
              className="h-7 w-40 rounded border border-rule-grey/70 bg-white px-2 text-xs text-ink placeholder:text-ink/45 focus-visible:border-brick focus-visible:outline-none"
            />
            <button
              type="submit"
              disabled={saving || !draftName.trim()}
              className="h-7 rounded bg-brick px-2.5 text-xs font-medium text-white transition-colors hover:bg-brick/90 focus-visible:outline-2 focus-visible:outline-brick disabled:opacity-50"
            >
              {saving ? "Saving…" : "Save"}
            </button>
            <button
              type="button"
              onClick={() => {
                setComposing(false);
                setDraftName("");
              }}
              className="h-7 rounded border border-rule-grey/55 bg-white px-2 text-xs text-ink/70 transition-colors hover:bg-sand-light hover:text-ink"
            >
              Cancel
            </button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setComposing(true)}
            className="ml-auto inline-flex h-7 items-center gap-1 rounded border border-rule-grey/55 bg-white px-2.5 text-xs font-medium text-ink transition-colors hover:border-brick/50 hover:bg-warm-sand hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
          >
            <Plus aria-hidden="true" className="size-3.5" />
            Save view
          </button>
        )
      ) : null}

      {error ? (
        <span role="alert" className="text-xs text-brick">
          {error}
        </span>
      ) : null}
    </div>
  );
}
