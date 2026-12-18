"use client";

import Image from "next/image";
import Link from "next/link";
import { Settings, Users } from "lucide-react";
import type { ReactNode } from "react";
import { SessionActions } from "@/components/auth/session-actions";

export type AppHeaderProps = {
  center?: ReactNode;
  rightExtra?: ReactNode;
  canManageArchive?: boolean;
  canManageUsers?: boolean;
  subtitle?: string;
};

export function AppHeader({
  center,
  rightExtra,
  canManageArchive = false,
  canManageUsers = false,
  subtitle,
}: AppHeaderProps) {
  return (
    <header className="flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-3 border-b border-rule-grey/50 bg-white px-4 py-2 sm:px-6">
      <div className="flex shrink-0 items-center gap-3 border-r border-rule-grey/35 pr-4">
        <Link
          href="/archive"
          className="inline-flex items-center gap-2.5 rounded-sm transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
        >
          <Image
            src="/IIHS-logo.svg"
            alt="IIHS"
            width={37}
            height={26}
            className="h-[24px] w-auto"
            priority
          />
          <span className="whitespace-nowrap font-serif text-[15px] font-medium tracking-[-0.015em] text-ink">
            Media Archive
          </span>
        </Link>
        {subtitle ? (
          <span className="hidden border-l border-rule-grey/35 pl-3 text-xs tracking-[0.01em] text-ink/60 sm:inline">
            {subtitle}
          </span>
        ) : null}
      </div>

      {center ? (
        <div className="flex min-w-0 flex-1 items-center justify-center px-2">
          {center}
        </div>
      ) : null}

      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        {rightExtra}
        {canManageArchive ? (
          <Link
            href="/settings"
            aria-label="Settings"
            title="Settings"
            className="grid size-9 place-items-center rounded-md border border-transparent text-ink/65 transition-colors hover:border-rule-grey/35 hover:bg-warm-sand/70 hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
          >
            <Settings aria-hidden="true" className="size-[18px]" strokeWidth={1.75} />
          </Link>
        ) : null}
        {canManageUsers ? (
          <Link
            href="/admin"
            aria-label="User administration"
            title="User administration"
            className="grid size-9 place-items-center rounded-md border border-transparent text-ink/65 transition-colors hover:border-rule-grey/35 hover:bg-warm-sand/70 hover:text-brick focus-visible:outline-2 focus-visible:outline-brick"
          >
            <Users aria-hidden="true" className="size-[18px]" strokeWidth={1.75} />
          </Link>
        ) : null}
        <SessionActions />
      </div>
    </header>
  );
}
