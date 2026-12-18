"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Archive, HardDrive, Search, Upload, Users } from "lucide-react";
import { UploadButtonAndDialog } from "@/components/archive/upload-dialog";
import ClickSpark from "@/components/react-bits/ClickSpark";

export type ArchiveNavSection =
  | "search"
  | "all-archive"
  | "browse"
  | "drives"
  | "inventory"
  | "projects"
  | "explore"
  | "people"
  | "review";

type PillarKey = "search" | "browse" | "people" | "inventory";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

function NavActiveIndicator({ activePillar }: { activePillar: PillarKey }) {
  const markerRef = useRef<HTMLSpanElement>(null);
  const [indicator, setIndicator] = useState<{ left: number; width: number } | null>(null);

  useIsomorphicLayoutEffect(() => {
    const updateIndicator = () => {
      const navEl = markerRef.current?.parentElement;
      const activeEl = navEl?.querySelector<HTMLElement>('[aria-current="page"]');
      if (!navEl || !activeEl) {
        setIndicator(null);
        return;
      }
      const navRect = navEl.getBoundingClientRect();
      const tabRect = activeEl.getBoundingClientRect();
      const inset = 12;
      const width = Math.max(0, tabRect.width - inset * 2);
      const left = tabRect.left - navRect.left + inset;
      setIndicator({ left, width });
    };

    updateIndicator();
    window.addEventListener("resize", updateIndicator);
    return () => window.removeEventListener("resize", updateIndicator);
  }, [activePillar]);

  return (
    <span
      ref={markerRef}
      aria-hidden="true"
      className={`pointer-events-none absolute bottom-0 left-0 h-0.5 bg-brick transition-[transform,width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
        indicator ? "opacity-100" : "opacity-0"
      }`}
      style={
        indicator
          ? {
              width: `${indicator.width}px`,
              transform: `translateX(${indicator.left}px)`,
            }
          : undefined
      }
    />
  );
}

function resolveActivePillar(
  active?: ArchiveNavSection,
  pathname?: string,
): PillarKey {
  if (pathname) {
    if (
      pathname.startsWith("/all-archive")
      || pathname.startsWith("/projects")
      || pathname.startsWith("/explore")
    ) {
      return "browse";
    }
    if (pathname.startsWith("/people")) return "people";
    if (pathname.startsWith("/drives")) return "inventory";
    if (pathname.startsWith("/archive")) return "search";
  }
  switch (active) {
    case "all-archive":
    case "browse":
    case "projects":
    case "explore":
      return "browse";
    case "people":
    case "review":
      return "people";
    case "drives":
    case "inventory":
      return "inventory";
    default:
      return "search";
  }
}

export function ArchiveSectionNav({
  active,
  pathname,
  canDrives = true,
  canProjects: _canProjects = true,
  canExplore: _canExplore = true,
  canPeople = false,
  canReview = false,
  facesEnabled,
  canReviewFaces,
  canUpload = true,
  onUploadClick,
}: {
  active?: ArchiveNavSection;
  pathname?: string;
  canDrives?: boolean;
  canProjects?: boolean;
  canExplore?: boolean;
  canPeople?: boolean;
  canReview?: boolean;
  facesEnabled?: boolean;
  canReviewFaces?: boolean;
  canUpload?: boolean;
  onUploadClick?: () => void;
}) {
  void _canProjects;
  void _canExplore;
  const activePillar = resolveActivePillar(active, pathname);
  const showPeople = Boolean(facesEnabled ?? (canPeople || canReview || canReviewFaces));

  const links: Array<{
    href: string;
    label: string;
    icon: typeof Search;
    key: PillarKey;
  }> = [
    { href: "/archive", label: "Search", icon: Search, key: "search" },
    { href: "/all-archive", label: "Browse", icon: Archive, key: "browse" },
    ...(showPeople
      ? [{ href: "/people", label: "People", icon: Users, key: "people" as const }]
      : []),
    ...(canDrives
      ? [{ href: "/drives", label: "Inventory", icon: HardDrive, key: "inventory" as const }]
      : []),
  ];

  return (
    <nav
      aria-label="Main sections"
      className="relative flex h-11 shrink-0 items-stretch gap-1 border-b border-rule-grey/45 bg-sand-light/45 px-4 sm:px-6"
    >
      {links.map(({ href, label, icon: Icon, key }) => {
        const isCurrent = activePillar === key;
        return (
          <Link
            key={key}
            href={href}
            aria-current={isCurrent ? "page" : undefined}
            className={`relative inline-flex items-center gap-2 px-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brick ${
              isCurrent ? "text-brick" : "text-ink/65 hover:text-ink"
            }`}
          >
            <Icon aria-hidden="true" className="size-4" strokeWidth={1.75} />
            <span>{label}</span>
          </Link>
        );
      })}
      <NavActiveIndicator activePillar={activePillar} />
      {canUpload ? (
        <div className="ml-auto flex items-center">
          <ClickSpark
            sparkColor="#8c2914"
            sparkSize={8}
            sparkRadius={14}
            sparkCount={6}
            duration={320}
            className="inline-flex h-auto w-auto items-center"
          >
            {onUploadClick ? (
              <button
                type="button"
                onClick={onUploadClick}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-brick/40 bg-warm-sand/85 px-3 text-xs font-medium text-brick transition-colors hover:border-brick hover:bg-warm-sand focus-visible:outline-2 focus-visible:outline-brick"
              >
                <Upload aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
                <span>Upload</span>
              </button>
            ) : (
              <UploadButtonAndDialog />
            )}
          </ClickSpark>
        </div>
      ) : null}
    </nav>
  );
}
