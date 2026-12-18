"use client";

import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export type ToastItem = {
  id: string;
  tone?: "info" | "success" | "error";
  title: string;
  detail?: string;
};

const TONE_CLASSES: Record<NonNullable<ToastItem["tone"]>, { card: string; bar: string; title: string }> = {
  info: {
    card: "bg-[var(--white)] border-[var(--rule-grey)]",
    bar: "bg-[var(--ink)]",
    title: "text-[var(--ink)]",
  },
  success: {
    card: "bg-[var(--warm-sand)] border-[var(--rule-grey)]",
    bar: "bg-[var(--ink)]",
    title: "text-[var(--ink)]",
  },
  error: {
    card: "bg-[var(--white)] border-[var(--brick)]",
    bar: "bg-[var(--brick)]",
    title: "text-[var(--brick)]",
  },
};

export function ToastRail({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  return (
    <div
      aria-live="polite"
      aria-atomic="false"
      className="pointer-events-none fixed bottom-5 right-5 z-50 flex w-[calc(100vw-2.5rem)] max-w-sm flex-col gap-2"
    >
      {toasts.map((toast) => {
        const tone = toast.tone ?? "info";
        const styles = TONE_CLASSES[tone];

        return (
          <div
            key={toast.id}
            role={tone === "error" ? "alert" : "status"}
            className={cn(
              "pointer-events-auto relative flex items-start gap-3 overflow-hidden rounded-[6px] border px-3.5 py-3 shadow-[0_2px_12px_rgba(34,34,34,0.08)]",
              styles.card,
            )}
          >
            <span
              aria-hidden="true"
              className={cn("mt-0.5 h-4 w-[2px] shrink-0 rounded-full", styles.bar)}
            />
            <div className="min-w-0 flex-1">
              <p className={cn("text-[13px] font-semibold leading-snug", styles.title)}>
                {toast.title}
              </p>
              {toast.detail ? (
                <p className="mt-1 text-[12px] leading-relaxed text-[var(--ink-muted)]">
                  {toast.detail}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label={`Dismiss ${toast.title}`}
              className="grid h-6 w-6 shrink-0 place-items-center rounded-[4px] text-[var(--ink-subtle)] transition-colors duration-150 hover:bg-[var(--sand-light)] hover:text-[var(--brick)] motion-reduce:transition-none"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
