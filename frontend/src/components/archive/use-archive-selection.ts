"use client";

import { useCallback, useMemo, useState } from "react";
import type { ArchiveResult } from "@/lib/archive-types";

export function useArchiveSelection(results: ArchiveResult[]) {
  const [selectedIdsRaw, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [lightboxIndex = null, setLightboxIndex] = useState<number | null>(null);
  const [compareOpen = false, setCompareOpen] = useState<boolean>(false);

  const selectedIds = useMemo(
    () => selectedIdsRaw ?? new Set<string>(),
    [selectedIdsRaw],
  );

  const selectedItems = useMemo(
    () => results.filter((item) => selectedIds.has(item.id)),
    [results, selectedIds],
  );

  const lightboxResult = useMemo(
    () => (lightboxIndex !== null ? (results[lightboxIndex] ?? null) : null),
    [lightboxIndex, results],
  );

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev ?? []);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const removeSelected = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev ?? []);
      next.delete(id);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const openLightboxForResult = useCallback(
    (result: ArchiveResult) => {
      const idx = results.findIndex((item) => item.id === result.id);
      if (idx >= 0) setLightboxIndex(idx);
    },
    [results],
  );

  const closeLightbox = useCallback(() => {
    setLightboxIndex(null);
  }, []);

  return {
    selectedIds,
    selectedItems,
    toggleSelect,
    removeSelected,
    clearSelection,
    lightboxIndex,
    lightboxResult,
    setLightboxIndex,
    openLightboxForResult,
    closeLightbox,
    compareOpen,
    setCompareOpen,
  };
}
