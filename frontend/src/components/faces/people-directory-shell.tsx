"use client";

import Image from "next/image";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Image as ImageIcon, Search, Settings, UserCheck, Users, Video } from "lucide-react";
import type { AuthenticatedUser } from "@/lib/server-session";
import { facesApi, type FaceDirectoryPerson } from "@/lib/faces-api";
import { ArchiveSectionNav } from "@/components/archive/archive-section-nav";
import { SessionActions } from "@/components/auth/session-actions";
import { PortraitHairline } from "@/components/ui/archive-hairline";

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function PersonAvatar({ person }: { person: FaceDirectoryPerson }) {
  const [failed, setFailed] = useState(false);
  if (!person.has_avatar || failed) {
    return (
      <div className="grid size-16 shrink-0 place-items-center rounded-full border border-rule-grey/40 bg-warm-sand text-base font-semibold text-brick">
        {initials(person.display_name)}
      </div>
    );
  }
  return (
    <Image
      src={facesApi.personAvatarUrl(person.id)}
      alt={person.display_name}
      width={64}
      height={64}
      unoptimized
      onError={() => setFailed(true)}
      className="size-16 shrink-0 rounded-full border border-rule-grey/40 object-cover"
    />
  );
}

export function PeopleDirectoryShell({ user }: { user: AuthenticatedUser }) {
  const [filter, setFilter] = useState("");
  const [sortBy, setSortBy] = useState<"appearances" | "name">("appearances");
  const canManage = ["SUPER_ADMIN", "ADMIN", "ARCHIVE_OPERATOR"].includes(user.role);
  const canManageUsers = ["SUPER_ADMIN", "ADMIN"].includes(user.role);
  const canReview = ["SUPER_ADMIN", "ADMIN", "REVIEWER"].includes(user.role);

  const directoryQuery = useQuery({
    queryKey: ["face-people-directory"],
    queryFn: facesApi.directory,
    retry: false,
  });

  const people = useMemo(() => {
    const list = directoryQuery.data ?? [];
    const needle = filter.trim().toLocaleLowerCase();
    const filtered = needle
      ? list.filter(
          (person) =>
            person.display_name.toLocaleLowerCase().includes(needle) ||
            (person.employee_id?.toLocaleLowerCase().includes(needle) ?? false),
        )
      : list;
    return [...filtered].sort((a, b) =>
      sortBy === "name"
        ? a.display_name.localeCompare(b.display_name)
        : b.total_appearances - a.total_appearances || a.display_name.localeCompare(b.display_name),
    );
  }, [directoryQuery.data, filter, sortBy]);

  return (
    <main className="min-h-screen bg-sand-light p-2 sm:p-4">
      <section
        aria-label="IIHS Media Archive people"
        className="mx-auto flex h-[calc(100dvh-16px)] w-full max-w-[1440px] flex-col overflow-hidden rounded-xl border border-rule-grey/60 bg-white shadow-[0_12px_40px_rgba(34,34,34,0.08)] sm:h-[calc(100dvh-32px)]"
      >
        <header className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-3 border-b border-rule-grey/45 bg-white px-4 py-2 sm:px-6">
          <div className="flex items-center gap-3 border-r border-rule-grey/40 pr-4">
            <Image src="/IIHS-logo.svg" alt="IIHS" width={37} height={26} className="h-6 w-auto" priority />
            <span className="whitespace-nowrap text-sm font-semibold text-ink">Media Archive</span>
          </div>
          <div className="flex min-w-0 items-center gap-1 sm:gap-2">
            {canManage ? (
              <Link
                href="/settings"
                aria-label="Settings"
                title="Settings"
                className="grid size-9 place-items-center rounded-md text-ink/65 transition-colors hover:bg-sand-light hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
              >
                <Settings className="size-4" strokeWidth={1.6} />
              </Link>
            ) : null}
            {canManageUsers ? (
              <Link
                href="/admin"
                aria-label="User administration"
                title="User administration"
                className="grid size-9 place-items-center rounded-md text-ink/65 transition-colors hover:bg-sand-light hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
              >
                <Users className="size-4" strokeWidth={1.6} />
              </Link>
            ) : null}
            <SessionActions />
          </div>
        </header>

        <ArchiveSectionNav active="people" canPeople canReview={canReview} />

        {canReview ? (
          <nav
            aria-label="People workspace views"
            className="flex shrink-0 items-center gap-2 border-b border-rule-grey/40 bg-white px-4 py-2 sm:px-6"
          >
            <Link
              href="/people"
              aria-current="page"
              className="inline-flex h-8 items-center gap-1.5 rounded-[5px] border border-brick bg-brick px-3 text-xs font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
            >
              <Users aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
              <span>Directory</span>
            </Link>
            <Link
              href="/people/review"
              className="inline-flex h-8 items-center gap-1.5 rounded-[5px] border border-rule-grey/55 bg-sand-light/70 px-3 text-xs font-medium text-ink/80 transition-colors hover:border-brick/45 hover:bg-warm-sand hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
            >
              <UserCheck aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
              <span>Review Queue</span>
            </Link>
          </nav>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-rule-grey/40 bg-warm-sand/45 px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <h1 className="font-serif text-xl font-medium tracking-tight text-ink">People</h1>
            <p className="mt-0.5 text-xs text-ink/65 tabular-nums">
              {directoryQuery.data
                ? `${directoryQuery.data.length.toLocaleString("en-US")} enrolled ${
                    directoryQuery.data.length === 1 ? "person" : "people"
                  }`
                : "Loading enrolled people…"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex h-10 items-center gap-2 rounded-md border border-rule-grey/60 bg-white px-3 text-ink focus-within:border-brick focus-within:ring-2 focus-within:ring-brick/15">
              <Search aria-hidden="true" className="size-4 text-ink/50" strokeWidth={1.6} />
              <input
                type="search"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="Filter by name…"
                aria-label="Filter people by name"
                className="w-44 bg-transparent text-sm outline-none placeholder:text-ink/45 sm:w-56"
              />
            </label>
            <select
              aria-label="Sort people"
              value={sortBy}
              onChange={(event) => setSortBy(event.target.value as "appearances" | "name")}
              className="h-10 rounded-md border border-rule-grey/60 bg-white px-3 text-xs font-medium text-ink outline-none transition-colors focus:border-brick focus:ring-2 focus:ring-brick/15"
            >
              <option value="appearances">Most spotted</option>
              <option value="name">Name (A–Z)</option>
            </select>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-4 sm:p-6">
          {directoryQuery.isLoading ? (
            <p className="text-sm text-ink/60">Loading people directory…</p>
          ) : directoryQuery.isError ? (
            <p role="alert" className="rounded-md border border-brick/30 bg-brick/5 px-4 py-3 text-sm text-brick">
              {directoryQuery.error instanceof Error ? directoryQuery.error.message : "Could not load people directory."}
            </p>
          ) : people.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-rule-grey/45 bg-sand-light p-10 text-center">
              <PortraitHairline surface="sand" className="mb-3" />
              <p className="font-serif text-lg font-normal text-ink">
                {filter.trim() ? "No enrolled people match that filter." : "No people enrolled yet."}
              </p>
              {canManageUsers && !filter.trim() ? (
                <p className="mt-2 text-xs text-ink/60">
                  Enroll employee reference photos in{" "}
                  <Link href="/settings" className="font-medium text-brick underline underline-offset-2">
                    Settings / People
                  </Link>
                  .
                </p>
              ) : null}
            </div>
          ) : (
            <div className="iihs-panel-enter grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {people.map((person) => (
                <Link
                  key={person.id}
                  href={`/people/${encodeURIComponent(person.id)}`}
                  className="iihs-card group flex items-center gap-4 rounded-lg border border-rule-grey/45 bg-white p-4 hover:bg-sand-light/55 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brick"
                >
                  <PersonAvatar person={person} />
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate text-sm font-semibold text-ink transition-colors group-hover:text-brick">
                      {person.display_name}
                    </h2>
                    {person.employee_id ? (
                      <p className="mt-0.5 truncate font-mono text-xs text-ink/55">{person.employee_id}</p>
                    ) : null}
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-ink/65 tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <ImageIcon aria-hidden="true" className="size-3.5 text-brick/75" strokeWidth={1.6} />
                        {person.image_count.toLocaleString("en-US")} {person.image_count === 1 ? "image" : "images"}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Video aria-hidden="true" className="size-3.5 text-brick/75" strokeWidth={1.6} />
                        {person.video_count.toLocaleString("en-US")} {person.video_count === 1 ? "video" : "videos"}
                      </span>
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
