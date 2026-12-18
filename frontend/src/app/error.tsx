"use client";

import Link from "next/link";
import { VaultHairline } from "@/components/ui/archive-hairline";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-[var(--warm-sand)] px-6 py-12 text-[var(--ink)]">
      <div className="w-full max-w-md rounded-[10px] border border-[var(--rule-grey)] bg-[var(--sand-light)] px-8 py-10 text-center shadow-[0_1px_2px_rgba(34,34,34,0.04)]">
        <div className="mb-5 flex justify-center">
          <VaultHairline surface="sand" />
        </div>

        <p className="text-[12px] font-semibold text-[var(--brick)]">
          IIHS Media Archive
        </p>

        <h1 className="mt-2 font-serif text-[28px] font-normal leading-[1.16] tracking-[-0.02em] text-[var(--ink)]">
          The archive hit an unexpected pause.
        </h1>

        <p className="mt-3 text-[13px] leading-[1.6] text-[var(--ink-muted)]">
          Something interrupted this view before it could finish loading. Your
          records remain intact — try reloading this view or return to the main
          archive.
        </p>

        {error?.digest ? (
          <p className="mt-4 font-mono text-[11px] text-[var(--ink-subtle)]">
            Reference: {error.digest}
          </p>
        ) : null}

        <div className="mt-7 flex flex-col items-center justify-center gap-2.5 sm:flex-row">
          <button
            type="button"
            onClick={() => reset()}
            className="inline-flex min-h-10 w-full cursor-pointer items-center justify-center rounded-[5px] border border-[var(--brick)] bg-[var(--brick)] px-5 text-[13px] font-semibold text-[var(--white)] transition-colors duration-150 hover:border-[var(--brick-hover)] hover:bg-[var(--brick-hover)] active:border-[var(--brick-active)] active:bg-[var(--brick-active)] motion-reduce:transition-none sm:w-auto"
          >
            Try again
          </button>

          <Link
            href="/archive"
            className="inline-flex min-h-10 w-full items-center justify-center rounded-[5px] border border-[var(--rule-grey)] bg-[var(--white)] px-5 text-[13px] font-semibold text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] hover:bg-[var(--sand-light)] motion-reduce:transition-none sm:w-auto"
          >
            Return to archive
          </Link>
        </div>
      </div>
    </main>
  );
}
